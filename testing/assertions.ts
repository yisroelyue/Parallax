/**
 * 硬断言引擎：只判定不依赖 LLM 文字输出的事实（事件 / 工具子序列 /
 * 用例目录文件终态 / 日志模式）。全部为确定性检查，失败即产品失败。
 *
 * 用例里的软判定（judge）不在此模块 —— 见 judge.ts。
 */

import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { AgentServerMessage } from '../src/shared/agent-protocol'
import type { StoredMessage } from '../src/shared/chat'
import { entityKey, type EntitySessionSnapshot } from '../src/shared/session'

// ———— 用例中的断言声明（YAML 结构的类型化）————

export interface FileExpect {
  /** 文件必须存在 / 必须不存在（缺省 true） */
  exists?: boolean
  equals?: string
  contains?: string
  /** 正则匹配（全文搜索） */
  matches?: string
}

export interface StepExpect {
  /** 等待一次性 Bot 的展示结果，不依赖主 Agent 内部通知。 */
  botResult?: { botId: string; contentMatches?: string }
  /** 自定义请求终态；缺省 agent.done（Bot 直接对话也以 agent.done 结束）。 */
  terminal?: string
  /** 本步应正常结束（收到 agent.done 且无 agent.error） */
  done?: boolean
  /** 本步不得出现 agent.error */
  noError?: boolean
  /** 工具调用名序列：子序列匹配（容忍模型多调只读工具），按调用发生顺序 */
  tools?: string[]
  /** 工具调用总次数上限（防失控循环） */
  maxToolCalls?: number
  /** 本步先收到 session.question（ask_user 链路）即视为步完成 */
  question?: boolean
  /** 目标会话状态断言：轮询该步目标实体，直到状态等于期望值或超时。 */
  sessionStatus?: 'idle' | 'running' | 'waiting_user'
  /** 目标会话最近一条 assistant 消息必须匹配此正则（忽略大小写）。 */
  lastAssistantMatches?: string
  /** 目标会话最近一条 assistant 消息不得匹配此正则（忽略大小写）。 */
  lastAssistantNotMatches?: string
  /** 主 Agent 会话里必须出现 Bot 内部通知（以「【Bot 」开头的 internalEvent 消息）。 */
  mainNotice?: boolean
  /** 命令 session.clear：新 sessionId 必须与清空前不同（清空 = 换新的会话目录）。 */
  sessionIdChanged?: boolean
  /** 用例目录文件终态断言（相对目录根的正斜杠路径） */
  files?: Record<string, FileExpect>
  /** 命令步骤：应答对象里必须非空的字段（点路径，如 segment / segment.id） */
  resultPaths?: string[]
  /** 命令步骤：应答字段等值断言（点路径 → 期望值；数值按 1e-6 容差） */
  resultEquals?: Record<string, unknown>
  /** 命令步骤：应答数值字段容差断言（点路径 → [期望值, 容差]），用于像素统计等 */
  resultNear?: Record<string, [number, number]>
}

export interface AssertionFailure {
  kind:
    | 'done'
    | 'error-event'
    | 'tools-subsequence'
    | 'tool-call-count'
    | 'file-missing'
    | 'file-unexpected'
    | 'file-content'
    | 'command-result'
    | 'no-terminal'
    | 'session'
  detail: string
}

// ———— 事件流断言 ————

/** 从事件流提取本步相关的消息（按 requestId 过滤；hello/ack 类无 requestId 的事件不算）。 */
export function eventsForStep(
  events: AgentServerMessage[],
  requestId: string,
): AgentServerMessage[] {
  return events.filter((event) => event.requestId === requestId)
}

/** 提取工具调用名序列（tool.start 的顺序）。 */
export function toolCallNames(events: AgentServerMessage[]): string[] {
  return events
    .filter((event) => event.type === 'tool.start')
    .map((event) => String(event.payload?.name ?? ''))
}

/** 子序列匹配：expected 依序出现在 actual 中（中间允许插入其他调用）。 */
export function isSubsequence(expected: string[], actual: string[]): boolean {
  let cursor = 0
  for (const name of actual) {
    if (cursor < expected.length && name === expected[cursor]) cursor++
  }
  return cursor === expected.length
}

/** 拼接本步 assistant 可见文本（llm.token 流），供 judge 与报告使用。 */
export function assistantText(events: AgentServerMessage[]): string {
  return events
    .filter((event) => event.type === 'agent.token' || event.type === 'llm.token')
    .map((event) => String(event.payload?.text ?? ''))
    .join('')
}

export function terminalOf(
  events: AgentServerMessage[],
): { type: 'agent.done' | 'agent.error'; event: AgentServerMessage } | null {
  for (const event of events) {
    if (event.type === 'agent.done') return { type: 'agent.done', event }
    if (event.type === 'agent.error') return { type: 'agent.error', event }
  }
  return null
}

export function assertEvents(
  expect: StepExpect,
  events: AgentServerMessage[],
): AssertionFailure[] {
  const failures: AssertionFailure[] = []
  if (expect.botResult) {
    const results = events.filter(event => event.type === 'bot.result')
      .map(event => event.payload?.result as { botId?: string; content?: string; status?: string })
      .filter(result => result?.botId === expect.botResult!.botId)
    if (results.length !== 1 || results[0].status !== 'completed'
      || (expect.botResult.contentMatches && !new RegExp(expect.botResult.contentMatches, 'i').test(results[0].content ?? ''))) {
      failures.push({ kind: 'session', detail: `一次性 Bot ${expect.botResult.botId} 未产生唯一且匹配的成功展示结果` })
    }
  }
  const terminal = terminalOf(events)
  const errorEvents = events.filter((event) => event.type === 'agent.error')

  if (expect.question) {
    const asked = events.some((event) => event.type === 'session.question')
    if (!asked) {
      failures.push({ kind: 'no-terminal', detail: '期望会话发起提问（session.question），但未出现' })
    }
    return failures
  }

  if (expect.terminal && expect.terminal !== 'agent.done') {
    if (!events.some(event => event.type === expect.terminal)) {
      failures.push({ kind: 'done', detail: `期望终态 ${expect.terminal}，但未出现` })
    }
  } else if (expect.done !== false) {
    if (!terminal || terminal.type !== 'agent.done') {
      failures.push({
        kind: 'done',
        detail: terminal
          ? `本步未正常结束：terminal=${terminal.type}（${terminal.event.error?.message ?? ''}）`
          : '超时未收到 agent.done / agent.error',
      })
    }
  }

  if (expect.noError !== false && errorEvents.length > 0) {
    for (const event of errorEvents) {
      failures.push({
        kind: 'error-event',
        detail: `agent.error: code=${event.error?.code ?? '?'} ${event.error?.message ?? ''}`,
      })
    }
  }

  if (expect.tools) {
    const actual = toolCallNames(events)
    if (!isSubsequence(expect.tools, actual)) {
      failures.push({
        kind: 'tools-subsequence',
        detail: `工具子序列不匹配：期望 [${expect.tools.join(' → ')}]，实际 [${actual.join(' → ') || '无'}]`,
      })
    }
  }

  if (expect.maxToolCalls !== undefined) {
    const count = events.filter((event) => event.type === 'tool.start').length
    if (count > expect.maxToolCalls) {
      failures.push({
        kind: 'tool-call-count',
        detail: `工具调用次数 ${count} 超过上限 ${expect.maxToolCalls}`,
      })
    }
  }

  return failures
}

// ———— 会话快照断言（Bot 直调 / 委托 / 清空）————

/** 最近一条 assistant 消息正文；没有则返回空串。 */
export function lastAssistantContent(snapshot: EntitySessionSnapshot): string {
  for (let index = snapshot.messages.length - 1; index >= 0; index--) {
    const message = snapshot.messages[index]
    if (message.role === 'assistant') return message.content
  }
  return ''
}

/** 主 Agent 收到的 Bot 内部通知：internalEvent 且以「【Bot 」开头。 */
export function isBotNotice(message: StoredMessage): boolean {
  return message.internalEvent === true && message.content.startsWith('【Bot ')
}

function summarizeMessages(messages: StoredMessage[], limit = 3): string {
  if (messages.length === 0) return '（空）'
  return messages
    .slice(-limit)
    .map((message) => `${message.role}${message.internalEvent ? '(internal)' : ''}: ${message.content.slice(0, 120)}`)
    .join(' | ')
}

/**
 * 「可以停止轮询」的判定：等状态回到期望值、Bot 通知出现、且（要求看回复时）
 * 本轮确实产出了 assistant 消息。
 *
 * 不把「回复内容匹配」作为停止条件：内容不对是断言问题，继续等到超时没有意义；
 * 只等「有没有产出」用于避开任务尚未开跑时状态同样是 idle 的抢跑。
 */
export function sessionSatisfied(
  expect: StepExpect,
  snapshot: EntitySessionSnapshot,
): boolean {
  if (expect.sessionStatus && snapshot.status !== expect.sessionStatus) return false
  if (expect.mainNotice && !snapshot.messages.some(isBotNotice)) return false
  const waitsForAssistant =
    expect.lastAssistantMatches !== undefined || expect.lastAssistantNotMatches !== undefined
  if (waitsForAssistant && lastAssistantContent(snapshot) === '') return false
  return true
}

/**
 * 会话快照断言：状态、最后一条 assistant 回复、主 Agent 通知。
 * 只做判定，轮询与超时由 runner 负责（见 waitForSessionState）。
 */
export function assertSessionSnapshot(
  expect: StepExpect,
  snapshot: EntitySessionSnapshot,
  label = '会话',
): AssertionFailure[] {
  const failures: AssertionFailure[] = []
  const key = entityKey(snapshot.entity)

  if (expect.sessionStatus && snapshot.status !== expect.sessionStatus) {
    failures.push({
      kind: 'session',
      detail: `${label} ${key} 状态不符：期望 ${expect.sessionStatus}，实际 ${snapshot.status}`,
    })
  }

  const last = lastAssistantContent(snapshot)
  if (expect.lastAssistantMatches !== undefined) {
    if (!new RegExp(expect.lastAssistantMatches, 'i').test(last)) {
      failures.push({
        kind: 'session',
        detail:
          `${label} ${key} 最近 assistant 回复未匹配：期望 /${expect.lastAssistantMatches}/i，` +
          `实际「${last.slice(0, 500) || '（无 assistant 消息）'}」`,
      })
    }
  }
  if (expect.lastAssistantNotMatches !== undefined) {
    if (new RegExp(expect.lastAssistantNotMatches, 'i').test(last)) {
      failures.push({
        kind: 'session',
        detail:
          `${label} ${key} 最近 assistant 回复包含不应出现的内容：` +
          `/${expect.lastAssistantNotMatches}/i，实际「${last.slice(0, 500)}」`,
      })
    }
  }

  if (expect.mainNotice && !snapshot.messages.some(isBotNotice)) {
    failures.push({
      kind: 'session',
      detail:
        `${label} ${key} 未出现 Bot 内部通知（需存在以「【Bot 」开头的 internalEvent 消息）；` +
        `最近消息：${summarizeMessages(snapshot.messages)}`,
    })
  }

  return failures
}

// ———— 命令步骤应答断言（runCommandStep 用）————

/** 点路径取值（a.b.c）；中途不是对象或字段不存在返回 undefined。 */
function getByPath(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (current, key) =>
      current !== null && typeof current === 'object'
        ? (current as Record<string, unknown>)[key]
        : undefined,
    source,
  )
}

/** 等值比较：数值走 1e-6 容差（浮点换算粉尘），其余严格相等。 */
function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'number' && typeof expected === 'number') {
    return Number.isFinite(actual) && Number.isFinite(expected)
      ? Math.abs(actual - expected) <= 1e-6
      : actual === expected
  }
  return actual === expected
}

/** 命令应答断言：resultPaths（非空）/ resultEquals（等值）/ resultNear（容差）。 */
export function assertCommandResult(
  commandName: string,
  result: unknown,
  expect: StepExpect,
): AssertionFailure[] {
  const failures: AssertionFailure[] = []
  for (const path of expect.resultPaths ?? []) {
    const value = getByPath(result, path)
    if (value === undefined || value === null) {
      failures.push({
        kind: 'command-result',
        detail: `命令 ${commandName} 应答缺少非空字段 ${path}：${JSON.stringify(result).slice(0, 500)}`,
      })
    }
  }
  if (expect.resultEquals) {
    for (const [path, expected] of Object.entries(expect.resultEquals)) {
      const actual = getByPath(result, path)
      if (!valuesEqual(actual, expected)) {
        failures.push({
          kind: 'command-result',
          detail: `命令 ${commandName} 应答字段 ${path} 不符：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
        })
      }
    }
  }
  if (expect.resultNear) {
    for (const [path, [expected, tolerance]] of Object.entries(expect.resultNear)) {
      const actual = getByPath(result, path)
      if (typeof actual !== 'number' || Math.abs(actual - expected) > tolerance) {
        failures.push({
          kind: 'command-result',
          detail: `命令 ${commandName} 应答数值 ${path} 超出 ${expected}±${tolerance}：实际 ${JSON.stringify(actual)}`,
        })
      }
    }
  }
  return failures
}

// ———— 文件终态断言（runner 直接读用例目录，不经 app）————

export async function assertFiles(
  caseDir: string | null,
  files: Record<string, FileExpect>,
): Promise<AssertionFailure[]> {
  const failures: AssertionFailure[] = []
  if (!caseDir) {
    failures.push({ kind: 'file-missing', detail: '用例声明了 files 断言但未声明 fixture' })
    return failures
  }
  for (const [relPath, expect] of Object.entries(files)) {
    const path = join(caseDir, ...relPath.split('/'))
    const shouldExist = expect.exists !== false
    if (!existsSync(path)) {
      if (shouldExist) failures.push({ kind: 'file-missing', detail: `文件不存在: ${relPath}` })
      continue
    }
    if (!shouldExist) {
      failures.push({ kind: 'file-unexpected', detail: `文件不应存在: ${relPath}` })
      continue
    }
    if (expect.equals === undefined && expect.contains === undefined && expect.matches === undefined) {
      continue
    }
    let content = ''
    try {
      content = await readFile(path, 'utf8')
    } catch (error) {
      failures.push({
        kind: 'file-content',
        detail: `读取失败 ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }
    if (expect.equals !== undefined && content !== expect.equals) {
      failures.push({
        kind: 'file-content',
        detail: `内容不相等: ${relPath}\n期望:\n${expect.equals}\n实际:\n${content}`,
      })
    }
    if (expect.contains !== undefined && !content.includes(expect.contains)) {
      failures.push({
        kind: 'file-content',
        detail: `内容未包含期望片段: ${relPath}\n期望包含: ${expect.contains}\n实际:\n${content}`,
      })
    }
    if (expect.matches !== undefined && !new RegExp(expect.matches, 'm').test(content)) {
      failures.push({
        kind: 'file-content',
        detail: `内容未匹配正则: ${relPath}\n正则: ${expect.matches}\n实际:\n${content}`,
      })
    }
  }
  return failures
}

/** frozen 断言：给定相对路径集合的内容必须与初始快照完全一致（防意外改动）。 */
export async function assertFrozen(
  caseDir: string | null,
  initial: Record<string, string>,
): Promise<AssertionFailure[]> {
  const failures: AssertionFailure[] = []
  for (const [relPath, before] of Object.entries(initial)) {
    const path = caseDir ? join(caseDir, ...relPath.split('/')) : relPath
    let after: string | null = null
    try {
      after = await readFile(path, 'utf8')
    } catch {
      // 读取失败按内容改变处理
    }
    if (after !== before) {
      failures.push({
        kind: 'file-content',
        detail: `冻结文件被改动: ${caseDir ? relPath : path}\n初始:\n${before.slice(0, 500)}\n实际:\n${(after ?? '<读取失败>').slice(0, 500)}`,
      })
    }
  }
  return failures
}

/** 收集用例目录快照（frozen 集合的初始内容），路径归一化为正斜杠相对路径。 */
export async function snapshotFiles(
  caseDir: string,
  relPaths: string[],
): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {}
  for (const relPath of relPaths) {
    const normalized = relPath.split('/').join(sep)
    const path = join(caseDir, normalized)
    try {
      snapshot[relative(caseDir, path).split(sep).join('/')] = await readFile(path, 'utf8')
    } catch {
      // 初始即不存在的文件记为不存在标记，断言时读失败即视为改动
      snapshot[relPath] = '<initial-read-failed>'
    }
  }
  return snapshot
}
