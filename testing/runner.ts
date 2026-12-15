/**
 * 用例执行器：装配隔离环境 → 逐 case 编排（fixture 复制 → 绝对路径
 * 预置 → 逐步发送与断言 → 会话复位 → 清理）→ 收集结果与日志切片。
 *
 * 关键语义：
 * - 「断言失败」（产品问题）与「环境失败」（LLM 网络/进程僵死/judge 故障）
 *   严格分流；环境失败自动重跑整个 case（上限 retryOnEnvError），重试通过
 *   不计入产品失败但标记 retried；
 * - app 进程跨 case 复用（真实 LLM 下重启代价过高），隔离靠 conversation.reset
 *   （清空所有实体会话与记忆）+ 每次重建用例目录。
 * - 会话按实体区分：chat.start 的 sessionId 即实体 key（agent / bot:<id>），
 *   Bot 直接对话与主 Agent 委托都走同一套事件与快照。
 */

import { cp, mkdir, readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import type { AgentClientMessage, AgentServerMessage } from '../src/shared/agent-protocol'
import { parseEntityKey, type EntitySessionSnapshot } from '../src/shared/session'
import {
  assertCommandResult,
  assertEvents,
  assertFiles,
  assertFrozen,
  assertSessionSnapshot,
  assistantText,
  sessionSatisfied,
  snapshotFiles,
  toolCallNames,
  type AssertionFailure,
  type StepExpect,
} from './assertions'
import { mergeIntoDataHome } from './bootstrap'
import { brief, toolArgBrief } from './format'
import { judgeReply, type JudgeVerdict } from './judge'
import type { CaseResult, CaseVerdict, StepResult } from './report'
import { TestTransport, TransportError } from './transport'

// ———— 用例定义（YAML 结构的类型化）————

export interface StepDef {
  /** 普通对话步骤：ClientMessage 字面量（type 必填；requestId/sessionId 由 runner 注入）。
   *  与 command 二选一。字符串值支持占位符 ${questionId} / ${sessionId}。 */
  send?: Record<string, unknown>
  /** 桥命令步骤（与 send 二选一），直接调测试桥能力而不经过 Agent，
   *  如 { cmd: session.get, entity: bot:lingo }。 */
  command?: { cmd: string } & Record<string, unknown>
  /** 本步目标会话实体（chat.start 的 sessionId）：agent（缺省）/ bot:<id>。
   *  后续步骤不写则沿用上一个值。 */
  to?: string
  expect?: StepExpect
  judge?: string
}

export interface TestCaseDef {
  name: string
  description?: string
  tags?: string[]
  /** fixtures/ 下的模板目录名；缺省为纯对话 */
  fixture?: string
  /** 数据目录（绝对路径或相对项目根）：内容合并进隔离数据根（dataHome），可重复。
   *  与 fixture（进 caseDir，供文件断言与 ${caseDir} 引用）不同，data 面向
   *  应用自身的数据（如用户 Bot）。相对路径按发起目录（项目根）解析。 */
  data?: string[]
  /** 每步等待终态事件的超时，缺省 180s（真实 LLM 需要余量） */
  timeoutMs?: number
  /** 环境失败重试次数，缺省 1 */
  retryOnEnvError?: number
  /** 相对用例目录（正斜杠）的冻结文件：内容必须保持初始状态 */
  frozen?: string[]
  steps: StepDef[]
}

export interface LlmEnv {
  url: string
  apiKey: string
  model: string
  platform?: string
}

export interface RunnerOptions {
  casesDir: string
  fixturesDir: string
  /** 本次 run 的根目录（报告、隔离 home/userData/case-dirs 都在其中） */
  runDir: string
  filter?: string
  smokeOnly?: boolean
  llm: LlmEnv
  /** 停滞判定阈值（毫秒）：连续这么久没有任何事件且无运行中工具即判环境失败。缺省 90s。 */
  stallMs?: number
  /** 执行进度回调：终端即时反馈的唯一来源（suite 与 quick 共用）。 */
  onProgress?: (event: RunnerProgressEvent) => void
}

/** 执行进度事件（只描述发生了什么，不负责打印）。 */
export type RunnerProgressEvent =
  | {
      type: 'step.start'
      caseName: string
      stepIndex: number
      totalSteps: number
      message: string
    }
  | {
      type: 'tool.start'
      caseName: string
      stepIndex: number
      name: string
      args: string
    }
  | {
      type: 'tool.end'
      caseName: string
      stepIndex: number
      name: string
      ok: boolean
      detail?: string
    }
  | { type: 'step.end'; caseName: string; stepIndex: number; result: StepResult }
  | { type: 'step.judge'; caseName: string; stepIndex: number; verdict: JudgeVerdict }
  | { type: 'case.retry'; caseName: string; attempt: number; error: string }

/** 环境失败（与产品断言失败区分，可重试）。 */
export class EnvFailure extends Error {}

// ———— 用例加载 ————

export async function loadCases(options: RunnerOptions): Promise<TestCaseDef[]> {
  const files = (await readdir(options.casesDir)).filter((name) => name.endsWith('.yaml'))
  const cases: TestCaseDef[] = []
  for (const file of files.sort()) {
    const raw = await readFile(join(options.casesDir, file), 'utf8')
    const parsed = parse(raw) as TestCaseDef
    if (!parsed?.name || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      throw new Error(`用例文件不合法（缺 name 或 steps 为空）: ${file}`)
    }
    for (const [index, step] of parsed.steps.entries()) {
      const hasSend = step?.send !== null && typeof step?.send === 'object'
      const hasCommand =
        step?.command !== null &&
        typeof step?.command === 'object' &&
        typeof step.command.cmd === 'string'
      if (hasSend === hasCommand) {
        throw new Error(
          `用例文件不合法（${file} 第 ${index + 1} 步必须且只能有 send 或 command）: ${parsed.name}`,
        )
      }
    }
    cases.push(parsed)
  }
  let selected = cases
  if (options.filter) selected = selected.filter((item) => item.name.includes(options.filter!))
  if (options.smokeOnly) {
    selected = selected.filter((item) => (item.tags ?? []).includes('smoke'))
  }
  return selected
}

// ———— 事件等待 ————

/** 停滞检测上下文：由 runStep 维护，waitForEvent 只读取。 */
interface StallWatch {
  idleMs: number
  lastActivityAt: () => number
  runningTools: () => number
  describe: () => string
}

/** 会话广播事件：不携带 requestId，按实体过滤后并入本步时间线。 */
const SESSION_BROADCAST_TYPES = new Set([
  'session.changed',
  'session.message',
  'session.question',
  'session.cleared',
])

/** 解析本步目标实体：显式 to 覆盖并沿用，缺省 agent。 */
function resolveTo(step: StepDef, context: StepContext): string {
  if (step.to) context.to = step.to
  return context.to
}

/** 读取实体当前会话快照（走命令通道，不经 Agent）。 */
function fetchSession(
  transport: TestTransport,
  entity: string,
): Promise<EntitySessionSnapshot> {
  return transport.command<EntitySessionSnapshot>({ cmd: 'session.get', entity }, 10_000)
}

/** 只有等待状态迁移或 Bot 通知时才轮询；单纯看最后一条回复取一次快照即可。 */
function needsSessionPolling(expect: StepExpect): boolean {
  return expect.sessionStatus !== undefined || expect.mainNotice === true
}

/**
 * 轮询会话直到断言全部通过或超时。
 *
 * Bot 委托这类异步流程只看一次快照会抢跑（任务尚未开跑时状态同样是 idle），
 * 所以状态/通知断言必须等到条件真正满足。超时返回最后一次快照与失败详情，
 * 由断言层写清期望与实际。
 */
async function waitForSessionState(
  transport: TestTransport,
  entity: string,
  expect: StepExpect,
  timeoutMs: number,
  label: string,
): Promise<{ snapshot: EntitySessionSnapshot; failures: AssertionFailure[] }> {
  // 没有状态迁移、只等一条通知时不必占满整步超时（通知在 Bot 终态后立即写入）
  const waitMs = expect.sessionStatus ? timeoutMs : Math.min(timeoutMs, 60_000)
  const deadline = Date.now() + waitMs
  let snapshot = await fetchSession(transport, entity)
  while (!sessionSatisfied(expect, snapshot) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300))
    snapshot = await fetchSession(transport, entity)
  }
  // 停止轮询后再统一判定（含“不得出现”这类反向断言）
  return { snapshot, failures: assertSessionSnapshot(expect, snapshot, label) }
}

/** 会话断言入口：需要时轮询，否则单次快照。 */
async function checkSessionExpectations(
  transport: TestTransport,
  entity: string,
  expect: StepExpect,
  timeoutMs: number,
  label: string,
): Promise<AssertionFailure[]> {
  if (needsSessionPolling(expect)) {
    return (await waitForSessionState(transport, entity, expect, timeoutMs, label)).failures
  }
  if (
    expect.lastAssistantMatches === undefined &&
    expect.lastAssistantNotMatches === undefined
  ) {
    return []
  }
  const snapshot = await fetchSession(transport, entity)
  return assertSessionSnapshot(expect, snapshot, label)
}

function waitForEvent(
  transport: TestTransport,
  predicate: (message: AgentServerMessage) => boolean,
  timeoutMs: number,
  timeoutLabel: string,
  stall?: StallWatch,
  existing?: AgentServerMessage[],
): Promise<AgentServerMessage> {
  const found = existing?.find(predicate)
  if (found) return Promise.resolve(found)
  return new Promise((resolve, reject) => {
    const off = transport.onEvent((event) => {
      if (event.kind !== 'agent.event') return
      if (predicate(event.message)) {
        cleanup()
        resolve(event.message)
      }
    })
    const timer = setTimeout(() => {
      cleanup()
      reject(new EnvFailure(`等待事件超时（${timeoutLabel}，${timeoutMs}ms）`))
    }, timeoutMs)
    // 停滞检测：卡住时不用干等到总超时。有工具在执行时不判定（长命令可能
    // 长时间无输出，属正常）；没有工具却长时间零事件，几乎都是链路僵死。
    const monitor = stall
      ? setInterval(() => {
          if (stall.runningTools() > 0) return
          const idle = Date.now() - stall.lastActivityAt()
          if (idle >= stall.idleMs) {
            cleanup()
            reject(
              new EnvFailure(
                `执行停滞：${Math.round(idle / 1000)}s 无任何事件（${timeoutLabel}）；${stall.describe()}`,
              ),
            )
          }
        }, 2_000)
      : null
    function cleanup(): void {
      clearTimeout(timer)
      if (monitor) clearInterval(monitor)
      off()
    }
  })
}

// ———— 单步执行 ————

export interface StepContext {
  /** 本步目标实体（chat.start 的 sessionId）：agent / bot:<id> */
  to: string
  caseDir: string | null
  lastQuestionId: string | null
  /** 发起提问的那个 chat.start 的 requestId：user.answer 会沿用原回合收尾 */
  questionRequestId: string | null
  /** 各实体最近一次观察到的会话 id（session.get / session.clear），供清空断言比较 */
  sessionIds: Record<string, string | null>
}

/** 深替换字符串值中的占位符：${questionId} / ${sessionId}（实体 key） / ${caseDir}。 */
function replacePlaceholders(value: unknown, context: StepContext): unknown {
  if (typeof value === 'string') {
    return value
      .replaceAll('${questionId}', context.lastQuestionId ?? '')
      .replaceAll('${sessionId}', context.to)
      .replaceAll('${caseDir}', context.caseDir ?? '')
  }
  if (Array.isArray(value)) return value.map((item) => replacePlaceholders(item, context))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, replacePlaceholders(child, context)]),
    )
  }
  return value
}

/** 命令步骤：直接调测试桥能力（如 session.get / session.clear），不产生 Agent 事件。 */
async function runCommandStep(
  transport: TestTransport,
  testCase: TestCaseDef,
  step: StepDef,
  stepIndex: number,
  context: StepContext,
  options: Pick<RunnerOptions, 'onProgress'> = {},
): Promise<StepResult> {
  const startedAt = Date.now()
  const timeoutMs = testCase.timeoutMs ?? 180_000
  resolveTo(step, context)
  const command = replacePlaceholders(step.command!, context) as { cmd: string } & Record<
    string,
    unknown
  >
  const entity = String((command as { entity?: unknown }).entity ?? context.to)
  const progress = options.onProgress
  progress?.({
    type: 'step.start',
    caseName: testCase.name,
    stepIndex,
    totalSteps: testCase.steps.length,
    message: `命令 ${command.cmd}`,
  })

  const failures: AssertionFailure[] = []
  let result: unknown = null
  try {
    result = await transport.command(command as never, timeoutMs)
  } catch (error) {
    // 命令显式失败 = 产品断言失败；传输类失败仍按环境失败处理
    if (error instanceof TransportError && error.code === 'COMMAND_ERROR') {
      failures.push({ kind: 'command-result', detail: `命令 ${command.cmd} 失败：${error.message}` })
    } else {
      throw error
    }
  }
  if (!failures.length && step.expect) {
    // session.get 带状态/通知断言时反复查询到条件满足，单次快照会抢跑
    if (command.cmd === 'session.get' && needsSessionPolling(step.expect)) {
      const outcome = await waitForSessionState(
        transport,
        entity,
        step.expect,
        timeoutMs,
        `命令 ${command.cmd}`,
      )
      result = outcome.snapshot
      failures.push(...outcome.failures)
    }
    failures.push(...assertCommandResult(command.cmd, result, step.expect))
    // 清空会话必须换到新目录：新 sessionId 与清空前不同
    if (step.expect.sessionIdChanged && command.cmd === 'session.clear') {
      const previous = context.sessionIds[entity] ?? null
      const next = (result as { sessionId?: unknown } | null)?.sessionId
      if (typeof next !== 'string' || !next || next === previous) {
        failures.push({
          kind: 'session',
          detail:
            `session.clear 后会话 id 未变化：清空前 ${previous ?? '（无）'}，` +
            `清空后 ${typeof next === 'string' ? next : '（缺失）'}`,
        })
      }
    }
  }
  // 记录会话 id，供后续步骤（如 sessionIdChanged）比较
  if (command.cmd === 'session.get' || command.cmd === 'session.clear') {
    const value = (result as { sessionId?: unknown } | null)?.sessionId
    if (typeof value === 'string') context.sessionIds[entity] = value
  }
  const stepResult: StepResult = {
    index: stepIndex,
    message: `命令 ${command.cmd}`,
    durationMs: Date.now() - startedAt,
    failures,
    assistantText: '',
    events: [],
  }
  progress?.({ type: 'step.end', caseName: testCase.name, stepIndex, result: stepResult })
  return stepResult
}

export async function runStep(
  transport: TestTransport,
  testCase: TestCaseDef,
  step: StepDef,
  stepIndex: number,
  attempt: number,
  context: StepContext,
  options: Pick<RunnerOptions, 'onProgress' | 'stallMs'> = {},
): Promise<StepResult> {
  if (step.command) {
    return runCommandStep(transport, testCase, step, stepIndex, context, options)
  }
  const send = step.send
  if (!send) throw new Error(`用例 ${testCase.name} 第 ${stepIndex + 1} 步缺少 send 或 command`)

  const startedAt = Date.now()
  const timeoutMs = testCase.timeoutMs ?? 180_000
  const requestId = `${testCase.name}-${stepIndex}-${attempt}-${startedAt.toString(36)}`
  const progress = options.onProgress
  // chat.start 的 sessionId 就是实体 key；Bot 直接对话同样走 chat.start
  const to = resolveTo(step, context)
  // user.answer 只负责唤醒挂起的提问，原回合仍用发起提问时的 requestId 收尾
  const sendType = String((send as { type?: unknown }).type ?? '')
  const requestIds = new Set<string>([requestId])
  if (sendType === 'user.answer' && context.questionRequestId) {
    requestIds.add(context.questionRequestId)
  }

  const message = {
    ...(replacePlaceholders(send, context) as Record<string, unknown>),
    requestId,
    sessionId: to,
  } as unknown as AgentClientMessage

  const stepMessage = String(
    (message as { payload?: { message?: unknown } }).payload?.message ?? message.type,
  )
  progress?.({
    type: 'step.start',
    caseName: testCase.name,
    stepIndex,
    totalSteps: testCase.steps.length,
    message: stepMessage,
  })

  // 先订阅收集，再发送，避免事件丢失；同时维护进度与停滞检测所需的活跃度。
  // 两类事件：带本步 requestId 的请求事件，以及按实体广播的会话事件（无 requestId）。
  const collected: AgentServerMessage[] = []
  const broadcasts: AgentServerMessage[] = []
  let lastActivityAt = Date.now()
  let runningTools = 0
  let lastEventType = '（无）'
  let lastTool = ''
  const off = transport.onEvent((event) => {
    if (event.kind !== 'agent.event') return
    const incoming = event.message
    const isRequestEvent =
      incoming.requestId !== undefined && requestIds.has(incoming.requestId)
    const isSessionBroadcast =
      incoming.requestId === undefined &&
      SESSION_BROADCAST_TYPES.has(incoming.type) &&
      (incoming.sessionId === to || incoming.sessionId === 'agent')
    const isBotResult = incoming.type === 'bot.result' &&
      (incoming.payload?.result as { botId?: string } | undefined)?.botId === step.expect?.botResult?.botId
    if (!isRequestEvent && !isSessionBroadcast && !isBotResult) return

    if (isRequestEvent) collected.push(incoming)
    else broadcasts.push(incoming)
    lastActivityAt = Date.now()
    lastEventType = incoming.type
    if (incoming.type === 'tool.start') {
      runningTools++
      lastTool = String(incoming.payload?.name ?? '?')
      progress?.({
        type: 'tool.start',
        caseName: testCase.name,
        stepIndex,
        name: lastTool,
        args: toolArgBrief(incoming.payload?.arguments),
      })
    } else if (incoming.type === 'tool.result' || incoming.type === 'tool.error') {
      runningTools = Math.max(0, runningTools - 1)
      progress?.({
        type: 'tool.end',
        caseName: testCase.name,
        stepIndex,
        name: String(incoming.payload?.name ?? '?'),
        ok: incoming.type === 'tool.result',
        detail: incoming.type === 'tool.error' ? brief(incoming.payload?.message) : undefined,
      })
    }
  })

  try {
    await transport.command({ cmd: 'agent.send', message }, 15_000)

    // 终态一律是 agent.done（主 Agent 与 Bot 直接对话相同）；提问链路等 session.question
    const wantsQuestion = step.expect?.question === true
    const expectedTerminal = step.expect?.terminal ?? 'agent.done'
    const terminal = await waitForEvent(
      transport,
      (msg) => {
        if (wantsQuestion) {
          // 主 Agent 的提问带 requestId；Bot 直接对话的提问由 BotManager 广播，无 requestId
          return (
            msg.type === 'session.question' &&
            ((msg.requestId !== undefined && requestIds.has(msg.requestId)) ||
              (msg.requestId === undefined && msg.sessionId === to))
          )
        }
        return (
          msg.requestId !== undefined &&
          requestIds.has(msg.requestId) &&
          (msg.type === expectedTerminal || msg.type === 'agent.error')
        )
      },
      timeoutMs,
      `${requestId} 终态`,
      {
        idleMs: options.stallMs ?? 90_000,
        lastActivityAt: () => lastActivityAt,
        runningTools: () => runningTools,
        describe: () =>
          `最后事件 ${lastEventType}${lastTool ? `，工具 ${lastTool}` : ''}，` +
          `工具调用 ${collected.filter((item) => item.type === 'tool.start').length} 次`,
      },
      [...collected, ...broadcasts],
    )
    if (terminal.type === 'session.question') {
      context.lastQuestionId = String(
        ((terminal.payload ?? {}) as Record<string, unknown>).questionId ?? '',
      )
      // Bot 的提问是广播（无 requestId），原回合收尾仍用本步 chat.start 的 requestId
      context.questionRequestId = terminal.requestId ?? requestId
    } else if (sendType === 'user.answer') {
      context.questionRequestId = null
    }

    // 环境失败判定：LLM 网络/服务类错误 → 抛 EnvFailure 交上层重试
    if (terminal.type === 'agent.error') {
      const code = terminal.error?.code ?? 'INTERNAL_ERROR'
      if (isLlmEnvError(code)) {
        throw new EnvFailure(`LLM 调用失败: code=${code} ${terminal.error?.message ?? ''}`)
      }
    }

    if (step.expect?.botResult) {
      await waitForEvent(transport, msg => msg.type === 'bot.result' &&
        (msg.payload?.result as { botId?: string } | undefined)?.botId === step.expect?.botResult?.botId,
      timeoutMs, '一次性 Bot 展示结果', undefined, [...collected, ...broadcasts])
    }
    // Bot 模板入口只负责发起；后续读取与继续必须使用实际任务/执行实体。
    const targetEntity = terminal.sessionId ?? to
    if (to.startsWith('bot:')) context.to = targetEntity
    const failures: AssertionFailure[] = assertEvents(step.expect ?? {}, [...collected, ...broadcasts])
    // 会话快照断言：Bot 直调等 Bot 回到 idle、读取最后一条 assistant 或主 Agent 通知
    if (!wantsQuestion && step.expect) {
      failures.push(
        ...(await checkSessionExpectations(transport, targetEntity, step.expect, timeoutMs, '会话')),
      )
    }
    if (step.expect?.files) {
      failures.push(...(await assertFiles(context.caseDir, step.expect.files)))
    }
    const result: StepResult = {
      index: stepIndex,
      message: stepMessage,
      durationMs: Date.now() - startedAt,
      failures,
      assistantText: assistantText(collected),
      events: [...collected, ...broadcasts],
    }
    progress?.({ type: 'step.end', caseName: testCase.name, stepIndex, result })
    return result
  } finally {
    off()
  }
}

/** LLM 网络与服务类错误（与产品内部错误区分，可重试）。 */
function isLlmEnvError(code: string): boolean {
  return (
    code.startsWith('LLM_') ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'FETCH_ERROR'
  )
}

// ———— 单 case 一次执行 ————

export async function runCaseOnce(
  transport: TestTransport,
  testCase: TestCaseDef,
  attempt: number,
  options: RunnerOptions,
  caseDir: string | null,
  frozenSnapshot: Record<string, string> | null,
): Promise<CaseResult> {
  const steps: StepResult[] = []
  const startedAt = Date.now()
  const allEvents: AgentServerMessage[] = []
  const off = transport.onEvent((event) => {
    // 只收集实体 key 合法的事件（agent / bot:<id>），忽略桥自身噪音
    if (
      event.kind === 'agent.event' &&
      event.message.sessionId &&
      parseEntityKey(event.message.sessionId)
    ) {
      allEvents.push(event.message)
    }
  })

  const baseResult = (): CaseResult => ({
    name: testCase.name,
    description: testCase.description,
    verdict: 'fail',
    durationMs: Date.now() - startedAt,
    retried: attempt > 0,
    steps,
    toolCalls: toolCallNames(allEvents),
  })

  try {
    // 用例隔离：清空所有实体会话（sessions/ 根）与记忆，并复位 runtime 上下文
    await transport.command({ cmd: 'conversation.reset' }, 10_000)

    const context: StepContext = {
      to: 'agent',
      caseDir,
      lastQuestionId: null,
      questionRequestId: null,
      sessionIds: {},
    }
    for (let index = 0; index < testCase.steps.length; index++) {
      const step = testCase.steps[index]
      const result = await runStep(transport, testCase, step, index, attempt, context, {
        onProgress: options.onProgress,
        stallMs: options.stallMs,
      })
      steps.push(result)
      if (step.judge) {
        try {
          const verdict: JudgeVerdict = await judgeReply(
            {
              criteria: step.judge,
              userMessage: result.message,
              replyText: result.assistantText,
              toolSummary: result.events
                .filter((event) => event.type === 'tool.start')
                .map(
                  (event) =>
                    `${String(event.payload?.name ?? '?')} ${JSON.stringify(event.payload?.arguments ?? {})}`,
                ),
            },
            options.llm,
          )
          result.judge = verdict
          options.onProgress?.({
            type: 'step.judge',
            caseName: testCase.name,
            stepIndex: index,
            verdict,
          })
        } catch (error) {
          throw new EnvFailure(
            `judge 执行失败: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
    }

    // case 级终态断言：冻结文件未被改动
    let frozenFailures: AssertionFailure[] = []
    if (frozenSnapshot) {
      frozenFailures = await assertFrozen(caseDir, frozenSnapshot)
    }
    for (const failure of frozenFailures) {
      // 挂一个虚拟步骤记录，保证失败详情进报告
      if (steps.length > 0) steps[steps.length - 1].failures.push(failure)
    }

    const failures = steps.flatMap((step) => step.failures)
    const judgeFailed = steps.some((step) => step.judge?.pass === false)
    const verdict: CaseVerdict = failures.length > 0 || judgeFailed ? 'fail' : 'pass'
    return { ...baseResult(), verdict }
  } catch (error) {
    // 环境失败向上抛（由 runCase 决定重试）；其他异常按产品失败记录并保留已有步骤
    if (error instanceof EnvFailure || error instanceof TransportError) throw error
    const result = baseResult()
    steps.push({
      index: steps.length,
      message: '（执行异常）',
      durationMs: 0,
      failures: [
        {
          kind: 'no-terminal',
          detail: `runner 异常: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      assistantText: '',
      events: [...allEvents],
    })
    return result
  } finally {
    off()
    // 跨 case 隔离由下一个 case 开头的 conversation.reset 完成（清空全部实体会话）
  }
}

// ———— 单 case 执行（含环境失败重试与用例目录重建）————

export async function runCase(
  transport: TestTransport,
  testCase: TestCaseDef,
  options: RunnerOptions,
): Promise<CaseResult> {
  const maxAttempts = 1 + (testCase.retryOnEnvError ?? 1)
  let lastEnvError = ''
  // 用例声明的数据目录合并进隔离数据根（幂等覆盖）；dataHome 约定 = runDir/home
  // （bootstrap 创建）。应用对用户 Bot 等数据是按需扫描的，启动后再合并也能看到。
  if (testCase.data?.length) {
    await mergeIntoDataHome(
      join(options.runDir, 'home'),
      testCase.data.map((item) => resolve(item)),
    )
  }
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // 每次尝试重建一次性用例目录（fixture → run 目录下），frozen 快照重建
    let caseDir: string | null = null
    let frozenSnapshot: Record<string, string> | null = null
    if (testCase.fixture) {
      const fixtureSrc = join(options.fixturesDir, testCase.fixture)
      if (!existsSync(fixtureSrc)) {
        throw new Error(`用例 ${testCase.name} 的 fixture 不存在: ${testCase.fixture}`)
      }
      caseDir = join(options.runDir, 'case-dirs', `${testCase.name}-attempt${attempt}`)
      await mkdir(join(options.runDir, 'case-dirs'), { recursive: true })
      await cp(fixtureSrc, caseDir, { recursive: true })
      if (testCase.frozen?.length) {
        frozenSnapshot = await snapshotFiles(caseDir, testCase.frozen)
      }
    }
    try {
      const result = await runCaseOnce(
        transport,
        testCase,
        attempt,
        options,
        caseDir,
        frozenSnapshot,
      )
      // 环境失败重试通过后仍标记 retried
      if (attempt > 0 && result.verdict === 'pass') result.retried = true
      return result
    } catch (error) {
      if (error instanceof EnvFailure || error instanceof TransportError) {
        lastEnvError = error instanceof EnvFailure ? error.message : `传输错误: ${error.message}`
        if (transport.isDead()) break
        options.onProgress?.({
          type: 'case.retry',
          caseName: testCase.name,
          attempt: attempt + 1,
          error: lastEnvError,
        })
        continue
      }
      throw error
    }
  }
  return {
    name: testCase.name,
    description: testCase.description,
    verdict: 'env-fail',
    durationMs: 0,
    retried: true,
    envError: lastEnvError,
    steps: [],
    toolCalls: [],
  }
}

/** 失败/env-fail case 采集日志切片（经桥读隔离目录内日志）。 */
export async function collectLogTail(transport: TestTransport): Promise<string | undefined> {
  try {
    const main = await transport.command<{ lines: string[] }>(
      { cmd: 'logs.read', target: 'main', tailLines: 60 },
      10_000,
    )
    const conversation = await transport.command<{ lines: string[] }>(
      { cmd: 'logs.read', target: 'conversation', tailLines: 60 },
      10_000,
    )
    const blocks: string[] = []
    if (conversation.lines.length > 0) {
      blocks.push(`— 对话事件（events.jsonl）—\n${conversation.lines.join('\n')}`)
    }
    if (main.lines.length > 0) blocks.push(`— 主日志（parallax.log）—\n${main.lines.join('\n')}`)
    return blocks.length > 0 ? blocks.join('\n\n') : undefined
  } catch {
    return undefined
  }
}
