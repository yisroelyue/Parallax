import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { cliRequestSnapshots, directCliCwd } from './direct-cli.js'
import { streamComplete, type LlmConfig, type LlmMessage } from '../llm/client.js'
import { extractAttachments } from '../llm/attachment-extractor.js'
import { toUserContent } from '../llm/content-adapter.js'
import { executeToolCalls } from '../agent/tool-scheduler.js'
import { BOT_SYSTEM_RULES } from './system-prompt.js'
import { buildSystemInfoBlock } from '../services/system-info.js'
import { findBotModule } from '../services/bot-service.js'
import { loadBotTools } from '../services/bot-loader.js'
import { resolveBotRules } from '../services/bot-rules-store.js'
import { appendSessionLog } from '../session-log.js'
import {
  appendSessionMessages,
  activeSessionId,
  ensureSession,
  createBotExecution,
  botTaskEntity,
  getSessionStatus,
  loadSessionMessages,
  replaceTurnMessages,
  setPendingQuestion,
  setSessionStatus,
} from '../../storage/session-store.js'
import { sessionTmpDir, userBotDataDir } from '../../storage/paths.js'
import { sessionDir } from '../../storage/paths.js'
import { ToolRegistry, isImageToolOutput, type FileUndoHooks } from '../tools/types.js'
import type { ImagePart } from '../llm/content-adapter.js'
import type { BotToolContext, BotModule, BotToolDefinition, CliClient } from './types.js'
import type { AgentQuestion } from '../protocol.js'
import type { ToolProgressLogData } from '../../../shared/agent-protocol.js'
import type { WsAttachment } from '../protocol.js'
import type { BotDefinition } from '../../../shared/bot-protocol.js'
import type { ChatAttachmentMeta, FileChangePreview, StoredMessage, ToolEvent } from '../../../shared/chat.js'
import { serializeToolResult, storedMessagesToSessionMessages, userStoredMessage, assistantStoredMessage } from '../agent/transcript.js'
import { entityKey, parseEntityKey, type SessionEntity, type SessionStatus } from '../../../shared/session.js'
import { DESKTOP_ACTION_TOOLS, clearDesktopSession } from '../tools/desktop-tools.js'
import { BROWSER_ACTION_TOOLS, clearBrowserSession } from '../tools/browser-tools.js'

/** 只给主 Agent 的工具：即使被误写进 Bot 的 tools 白名单，Bot 会话里也不生效。 */
const MAIN_ONLY_TOOLS = new Set([
  'delegate_to_bot', 'read_task', 'list_tasks',
  'schedule_wake', 'list_scheduled', 'cancel_scheduled',
  'read_bot_rules', 'update_bot_rules',
  'list_todos', 'edit_todo',
])

/** 主动上报节流：两次之间至少 10 秒，每次执行最多 8 次。 */
const NOTIFY_MIN_INTERVAL_MS = 10_000
const NOTIFY_MAX_PER_EXECUTION = 8
const CLI_CONTEXT_NOTICE = '当前显示本次对话的消息和转发内容，不包含 CLI 内部的系统提示、项目规则及工具上下文。'

interface PendingQuestion {
  entity: SessionEntity
  resolve: (answers: string[][]) => void
  reject: (error: Error) => void
}

export interface BotSendOptions {
  entity?: SessionEntity
  taskId?: string
  attachments?: WsAttachment[]
  storedAttachments?: ChatAttachmentMeta[]
  clientMessageId?: string
  delegationId?: string
  wakeAgent?: boolean
  wakeSignal?: AbortSignal
  agentSessionId?: string
  onEvent?: (type: string, payload: Record<string, unknown>) => void
  signal?: AbortSignal
}

export interface BotExecution {
  botId: string
  entity: SessionEntity
  module: BotModule
  tools: BotToolDefinition[]
  text: string
  origin: 'user' | 'agent'
  turn: number
  attachments: WsAttachment[]
  storedAttachments: ChatAttachmentMeta[]
  clientMessageId?: string
  delegationId?: string
  wakeAgent: boolean
  wakeSignal?: AbortSignal
  agentSessionId?: string
  onEvent?: (type: string, payload: Record<string, unknown>) => void
  signal?: AbortSignal
  userMessage?: StoredMessage
  resolve: (result: { status: 'completed' | 'failed' | 'cancelled'; content: string }) => void
  reject: (error: Error) => void
  settled: boolean
}

export interface BotSendResult {
  entity: SessionEntity
  turn: number
  completion: Promise<{ status: 'completed' | 'failed' | 'cancelled'; content: string }>
}

/** 通知的唤醒策略；signal 与会话目录 id 仅在主进程内传递。 */
export interface BotNoticePolicy {
  wakeAgent: boolean
  wakeSignal?: AbortSignal
  agentSessionId?: string
  delegationId?: string
}

export interface DelegationComplete extends BotNoticePolicy {
  botId: string
  botName: string
  taskId?: string
  delegationId: string
  status: 'completed' | 'failed' | 'cancelled'
  summary?: string
  error?: string
}

export interface BotManagerOptions {
  registry: ToolRegistry
  undo?: FileUndoHooks
  getConfig: () => Promise<LlmConfig | null>
  onStatus: (entity: SessionEntity, status: SessionStatus) => void
  onMessage: (entity: SessionEntity, message: StoredMessage) => void
  onQuestion: (entity: SessionEntity, questionId: string, questions: AgentQuestion[]) => void
  onProgress: (entity: SessionEntity, notice: string, policy: BotNoticePolicy) => void
  onLog?: (entity: SessionEntity, entry: NonNullable<Awaited<ReturnType<typeof appendSessionLog>>>) => void
  onResult?: (result: import('../../../shared/task-protocol.js').BotResultNotice) => void
  onDelegationComplete: (payload: DelegationComplete) => void
  maxConcurrentRuns?: number
}

/** Bot 会话执行器：保留执行循环与工具白名单，状态/历史/日志全部落到实体会话目录。 */
export class BotManager {
  private readonly waiting: BotExecution[] = []
  private readonly controllers = new Map<string, AbortController>()
  private readonly questions = new Map<string, PendingQuestion>()
  private readonly notifyAt = new Map<string, number>()
  private readonly notifyCount = new Map<string, number>()
  private readonly activeEntities = new Set<string>()
  private readonly activeTasks = new Map<string, BotExecution>()
  private readonly contexts = new Map<string, { sessionId: string; turn?: number; messages: LlmMessage[]; tools: { name: string; description: string }[]; notice?: string; cliRequests?: ReturnType<typeof cliRequestSnapshots> }>()
  private readonly maxConcurrent: number
  private readonly cliClients = new Map<string, CliClient>()
  private readonly usedExecutions = new Set<string>()
  private questionTail: Promise<void> = Promise.resolve()
  private active = 0
  private disposed = false

  constructor(private readonly options: BotManagerOptions) {
    this.maxConcurrent = Math.max(1, options.maxConcurrentRuns ?? 4)
  }

  entityOf(botId: string): SessionEntity {
    return { kind: 'bot', id: botId }
  }

  isBusy(entity: SessionEntity): boolean {
    return entity.kind === 'bot' && getSessionStatus(entity) !== 'idle'
  }

  /** 查看上下文不创建会话；执行中直接投影本轮消息，空闲时按下一次请求的规则构建。 */
  async previewContext(botId: string, scope?: SessionEntity) {
    const entity = scope ?? this.entityOf(botId)
    const sessionId = activeSessionId(entity)
    const current = this.contexts.get(entityKey(entity))
    if (current && current.sessionId === sessionId) {
      return { messages: current.messages.map((message) => ({ ...message })), tools: current.tools, notice: current.notice, cliRequests: current.cliRequests }
    }
    const module = await findBotModule(botId)
    if (!module) throw new Error(`找不到 Bot：${botId}`)
    const bot = module.definition
    if (module.createCli) {
      // CLI 自己维护模型上下文；这里仅展示 Parallax 保存的聊天记录，不伪造代理提示词。
      const history = await loadSessionMessages(entity)
      return { messages: storedMessagesToSessionMessages(history), tools: [], notice: CLI_CONTEXT_NOTICE, cliRequests: cliRequestSnapshots(history) }
    }
    const customTools = await loadBotTools(bot)
    this.validateTools(bot, customTools)
    const tools = this.createScopedRegistry(bot, customTools).definitionsForBot()
      .map(({ name, description }) => ({ name, description }))
    const history = storedMessagesToSessionMessages(await loadSessionMessages(entity))
      .filter((message) => message.role !== 'system')
    const prompt = await this.buildPrompt(bot, sessionId ? sessionTmpDir(entity, sessionId) : undefined)
    return { messages: [{ role: 'system', content: prompt }, ...history], tools }
  }

  private async buildPrompt(bot: BotDefinition, tempDir?: string): Promise<string> {
    const rules = await resolveBotRules(bot)
    const instructions = tempDir ? rules.replaceAll('{{PARALLAX_TEMP_DIR}}', tempDir) : rules
    return [
      BOT_SYSTEM_RULES,
      await buildSystemInfoBlock(),
      `你是专业 Bot「${bot.name}」（${bot.tag}）。${bot.interactionType === 'stateless' ? '这是一次独立执行，完成本次输入即可。' : bot.interactionType === 'conversation' ? '这是可持续的独立对话，请结合本会话上下文回复。' : '这是独立持久任务，按用户或主 Agent 的最新消息工作。'}`,
      instructions,
    ].filter(Boolean).join('\n\n')
  }

  async send(
    botId: string,
    text: string,
    origin: 'user' | 'agent',
    options: BotSendOptions = {},
  ): Promise<BotSendResult> {
    if (this.disposed) throw new Error('Bot 服务已停止')
    options.signal?.throwIfAborted()
    if (!text.trim()) throw new Error('Bot 消息不能为空')
    const module = await findBotModule(botId)
    if (!module) throw new Error(`找不到 Bot：${botId}`)
    const bot = module.definition
    if (this.waiting.length >= 50) throw new Error('Bot 排队消息已达到上限（50）')

    const entity = options.entity ?? (options.taskId
      ? await botTaskEntity(options.taskId, bot.id)
      : await createBotExecution(bot, text))
    if (entity.kind !== 'bot' || entity.id !== bot.id || (!entity.conversation && !entity.taskId && !entity.executionId)) throw new Error('Bot 执行需要有效任务或执行标识')
    if (entity.taskId) await botTaskEntity(entity.taskId, bot.id)
    if (bot.interactionType !== (entity.conversation ? 'conversation' : entity.executionId ? 'stateless' : 'task')) throw new Error('Bot 类型与任务不匹配')
    if (entity.executionId) {
      if (this.usedExecutions.has(entity.executionId)) throw new Error('一次性执行不可续聊，请重新调用 Bot')
      this.usedExecutions.add(entity.executionId)
    }
    const sessionId = await ensureSession(entity)
    const cached = this.contexts.get(entityKey(entity))
    const lastTurn = cached?.sessionId === sessionId ? cached.turn : undefined
    const history = lastTurn === undefined ? await loadSessionMessages(entity) : []
    const queued = this.waiting.filter((item) => entityKey(item.entity) === entityKey(entity))
    const turn = Math.max(
      lastTurn ?? 0,
      ...history.map((item) => item.turn ?? 0),
      ...queued.map((item) => item.turn),
      this.activeTasks.get(entityKey(entity))?.turn ?? 0,
    ) + 1

    let resolve!: BotExecution['resolve']
    let reject!: BotExecution['reject']
    const completion = new Promise<{ status: 'completed' | 'failed' | 'cancelled'; content: string }>(
      (res, rej) => {
        resolve = res
        reject = rej
      },
    )
    const task: BotExecution = {
      botId: bot.id,
      entity,
      module,
      tools: [],
      text: module.createCli ? text : text.trim(),
      origin,
      turn,
      attachments: options.attachments ?? [],
      storedAttachments: options.storedAttachments ?? [],
      clientMessageId: options.clientMessageId,
      delegationId: options.delegationId,
      wakeAgent: bot.interactionType !== 'stateless' && (options.wakeAgent ?? (origin === 'agent' && Boolean(options.delegationId))),
      wakeSignal: options.wakeSignal,
      agentSessionId: options.agentSessionId,
      onEvent: options.onEvent,
      signal: options.signal,
      resolve,
      reject,
      settled: false,
    }
    options.signal?.throwIfAborted()
    this.waiting.push(task)
    // 后台脚本重载或配置变化只撤销这一条排队消息，不取消同 Task 的用户回合。
    const abortQueued = () => {
      const index = this.waiting.indexOf(task)
      if (index < 0) return
      this.waiting.splice(index, 1)
      if (!task.settled) {
        task.settled = true
        this.reportCompletion(task, 'cancelled', '已取消')
        task.resolve({ status: 'cancelled', content: '已取消' })
      }
    }
    options.signal?.addEventListener('abort', abortQueued, { once: true })
    void completion.then(() => options.signal?.removeEventListener('abort', abortQueued))
    this.drain()
    return { entity, turn, completion }
  }

  private validateTools(bot: BotDefinition, customTools: BotToolDefinition[]): void {
    const names = this.options.registry.expandNames(bot.tools)
    const sharedNames = new Set(this.options.registry.botToolNames())
    const customNames = new Set(customTools.map((tool) => tool.name))
    const conflicts = [...customNames].filter((name) => sharedNames.has(name) || !this.options.registry.expandNames([name]).includes(name))
    if (conflicts.length) throw new Error(`Bot「${bot.name}」的自有工具与共享工具重名：${conflicts.join('、')}`)
    const forbidden = names.filter((name) => MAIN_ONLY_TOOLS.has(name))
    if (forbidden.length) throw new Error(`Bot「${bot.name}」不能使用主 Agent 专属工具：${forbidden.join('、')}`)
    const unknown = names.filter((name) => !sharedNames.has(name) && !customNames.has(name))
    if (unknown.length) throw new Error(`Bot「${bot.name}」配置了未知工具：${unknown.join('、')}`)
  }

  private drain(): void {
    while (!this.disposed && this.active < this.maxConcurrent) {
      const index = this.waiting.findIndex((item) => !this.activeEntities.has(entityKey(item.entity)))
      if (index < 0) return
      const [task] = this.waiting.splice(index, 1)
      this.active++
      this.activeEntities.add(entityKey(task.entity))
      this.activeTasks.set(entityKey(task.entity), task)
      void this.execute(task).finally(() => {
        this.active--
        this.activeEntities.delete(entityKey(task.entity))
        this.activeTasks.delete(entityKey(task.entity))
        this.drain()
      })
    }
  }

  private async prepare(task: BotExecution): Promise<string> {
    await mkdir(userBotDataDir(task.botId), { recursive: true })
    const sessionId = await ensureSession(task.entity)
    if (!task.userMessage) {
      const stored = userStoredMessage({
        from: task.origin,
        to: `bot:${task.botId}`,
        id: task.clientMessageId ?? randomUUID(),
        text: task.text,
        turn: task.turn,
        attachments: task.storedAttachments,
        origin: task.origin,
        ...(task.delegationId ? { delegationId: task.delegationId } : {}),
      })
      task.userMessage = stored
      await appendSessionMessages(task.entity, [stored], sessionId)
      this.options.onMessage(task.entity, stored)
    }
    const customTools = task.module.createCli ? [] : await loadBotTools(task.module.definition).catch((error) => {
      throw new Error(`Bot「${task.module.definition.name}」工具加载失败：${error instanceof Error ? error.message : String(error)}`)
    })
    if (!task.module.createCli) this.validateTools(task.module.definition, customTools)
    task.tools = customTools
    setSessionStatus(task.entity, 'running')
    this.options.onStatus(task.entity, 'running')
    void this.log(task.entity, {
      kind: 'session',
      message: task.origin === 'agent' ? `收到主 Agent 委托（第 ${task.turn} 轮）` : `用户消息（第 ${task.turn} 轮）`,
      data: { turn: task.turn, delegationId: task.delegationId },
    })
    return sessionId
  }

  private async execute(task: BotExecution): Promise<void> {
    const bot = task.module.definition
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('Bot 执行超时'))
    }, bot.timeoutMs)
    this.controllers.set(entityKey(task.entity), controller)
    const abort = () => controller.abort(new Error('用户取消'))
    task.signal?.addEventListener('abort', abort, { once: true })
    if (task.signal?.aborted) abort()

    let sessionId = ''
    let content = ''
    let status: 'completed' | 'failed' | 'cancelled' = 'failed'
    let turnMessages: StoredMessage[] = []
    const progressEvents = new Map<string, ToolEvent>()
    const reportProgress = async (id: string, text: string) => {
      if (controller.signal.aborted || activeSessionId(task.entity) !== sessionId) return
      const event = progressEvents.get(id)
      if (!event || !event.running || !text.trim()) return
      const combined = `${event.progress ? `${event.progress}\n\n` : ''}${text}`
      event.progress = combined.length > 12_000 ? `……[较早过程已截断]……\n${combined.slice(-11_900)}` : combined
      const entry = await appendSessionLog(task.entity, {
        kind: 'tool', message: event.progress,
        data: { toolProgress: { id, name: event.name, turn: task.turn, sessionId } } satisfies ToolProgressLogData,
      })
      if (entry && !controller.signal.aborted && activeSessionId(task.entity) === sessionId) this.options.onLog?.(task.entity, entry)
    }
    try {
      controller.signal.throwIfAborted()
      if (task.entity.kind === 'bot' && task.entity.taskId) await botTaskEntity(task.entity.taskId, task.botId)
      controller.signal.throwIfAborted()
      sessionId = await this.prepare(task)
      turnMessages = task.userMessage ? [task.userMessage] : []
      if (task.module.createCli) {
        const cwd = await directCliCwd()
        controller.signal.throwIfAborted()
        const paths = task.storedAttachments.map(item => `${item.fileName}：${resolve(sessionDir(task.entity, sessionId), item.localPath)}`)
        let prompt = paths.length ? `${task.text}\n\n附件本地路径：\n${paths.join('\n')}` : task.text
        const previous = (await loadSessionMessages(task.entity)).filter(message => message.id !== task.userMessage?.id)
        if (!this.cliClients.has(entityKey(task.entity)) && previous.length) {
          const history = previous.map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`).join('\n\n')
          prompt = `以下为此持久任务已保存的对话，请在此基础上继续：\n\n${history}\n\n本次输入：\n${prompt}`
        }
        if (task.userMessage) {
          task.userMessage.cliRequest = { cwd, prompt }
          await replaceTurnMessages(task.entity, task.turn, turnMessages, sessionId)
        }
        const history = await loadSessionMessages(task.entity)
        const cliMessages: LlmMessage[] = storedMessagesToSessionMessages(history)
        const latest = cliMessages.at(-1)
        if (latest?.role === 'user') latest.content = prompt
        this.contexts.set(entityKey(task.entity), { sessionId, messages: cliMessages, tools: [], notice: CLI_CONTEXT_NOTICE, cliRequests: cliRequestSnapshots(history) })
        let client = this.cliClients.get(entityKey(task.entity))
        if (!client) {
          client = task.module.createCli()
          this.cliClients.set(entityKey(task.entity), client)
        }
        let streamed = ''
        let streamedMessage: LlmMessage | undefined
        content = await client.run({
          prompt, cwd, dataDir: userBotDataDir(task.botId), signal: controller.signal,
          onText: (text) => {
            if (!text || controller.signal.aborted || activeSessionId(task.entity) !== sessionId) return
            streamed += text
            if (!streamedMessage) {
              streamedMessage = { role: 'assistant', content: '' }
              cliMessages.push(streamedMessage)
            }
            streamedMessage.content = streamed
            task.onEvent?.('llm.token', { text })
          },
          onProgress: async (text) => {
            // CLI 原生过程只进入日志，不伪装成 Parallax 工具步骤。
            if (controller.signal.aborted || activeSessionId(task.entity) !== sessionId || !text.trim()) return
            await this.log(task.entity, { kind: 'notice', message: text, data: { turn: task.turn, source: 'cli' } })
          },
        })
        controller.signal.throwIfAborted()
        turnMessages.push(assistantStoredMessage({
          from: `bot:${task.botId}`, to: task.origin, delegationId: task.delegationId,
          id: randomUUID(), text: content, turn: task.turn, toolEvents: [], fileChanges: [],
        }))
        await replaceTurnMessages(task.entity, task.turn, turnMessages, sessionId)
        if (!controller.signal.aborted && activeSessionId(task.entity) === sessionId && content.startsWith(streamed) && content.length > streamed.length) task.onEvent?.('llm.token', { text: content.slice(streamed.length) })
        status = 'completed'
        return
      }
      const config = await this.options.getConfig()
      if (!config) throw new Error('模型配置不可用')
      const cached = this.contexts.get(entityKey(task.entity))
      const taskTempDir = sessionTmpDir(task.entity, sessionId)
      await mkdir(taskTempDir, { recursive: true })
      const prompt = await this.buildPrompt(bot, taskTempDir)
      await extractAttachments(task.attachments, controller.signal)
      // 首次加载时本轮用户消息已经落盘，只有复用内存时才追加。
      const messages: LlmMessage[] = cached?.sessionId === sessionId && cached.turn === task.turn - 1
        ? cached.messages
        : [{ role: 'system', content: prompt }, ...storedMessagesToSessionMessages(await loadSessionMessages(task.entity))]
      controller.signal.throwIfAborted()
      if (activeSessionId(task.entity) !== sessionId) throw new Error('会话已切换')
      if (messages === cached?.messages && task.userMessage) {
        messages[0] = { role: 'system', content: prompt }
        messages.push(...storedMessagesToSessionMessages([task.userMessage]))
      }
      const last = messages[messages.length - 1]
      if (last?.role === 'user') last.content = toUserContent(task.text, task.attachments)

      const scoped = this.createScopedRegistry(bot, task.tools, reportProgress)
      const tools = scoped.definitionsForBot().map((tool) => ({ type: 'function', function: tool }))
      this.contexts.set(entityKey(task.entity), {
        sessionId,
        turn: task.turn,
        messages,
        tools: tools.map(({ function: { name, description } }) => ({ name, description })),
      })
      turnMessages = task.userMessage ? [task.userMessage] : []
      let result = ''
      let finished = false
      let consecutiveScreenshots = 0
      let lastErrorSignature = ''
      let repeatedErrors = 0
      const tailImages: Array<{ caption: string; image: ImagePart }> = []
      const sessionDirPath = sessionDir(task.entity, sessionId)

      for (let step = 0; step < bot.maxSteps; step++) {
        controller.signal.throwIfAborted()
        task.onEvent?.('step.start', { turn: task.turn, step: step + 1 })
        const response = await streamComplete(
          config,
          messages,
          tools,
          controller.signal,
          (text) => {
            // 结构化回复须先校验、格式化，再经正式会话消息展示，避免中间 JSON 外露。
            if (!task.module.formatResult) task.onEvent?.('llm.token', { text })
          },
          { kind: 'session', entity: task.entity, turn: task.turn, sessionId },
          tailImages,
        )
        messages.push({
          role: 'assistant',
          content: response.content,
          ...(response.toolCalls.length
            ? { tool_calls: response.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
            : {}),
        })
        result = response.content
        if (response.content.trim()) {
          void this.log(task.entity, { kind: 'llm', message: response.content, data: { turn: task.turn } })
        }
        const toolEvents: ToolEvent[] = response.toolCalls.map((call) => ({
          id: call.id,
          name: call.name,
          running: true,
          error: false,
          parameters: call.arguments,
        }))
        const changes: FileChangePreview[] = []
        for (const event of toolEvents) progressEvents.set(event.id, event)
        if (!response.toolCalls.length) {
          // 最终回复按 Bot 定义的展示格式落盘（例如 Lingo 把 JSON 格式化成「原文/译文/语言/定义」）
          const finalText = task.module.formatResult ? task.module.formatResult(response.content) : response.content
          messages[messages.length - 1].content = finalText
          result = finalText
          turnMessages.push(assistantStoredMessage({
            from: `bot:${task.botId}`,
            to: task.origin,
            delegationId: task.delegationId,
            id: randomUUID(),
            text: finalText,
            turn: task.turn,
            toolEvents: [],
            fileChanges: [],
          }))
          await replaceTurnMessages(task.entity, task.turn, turnMessages, sessionId)
          if (task.module.formatResult && !controller.signal.aborted && activeSessionId(task.entity) === sessionId) {
            task.onEvent?.('llm.token', { text: finalText })
          }
          finished = true
          break
        }

        for (const call of response.toolCalls) {
          task.onEvent?.('tool.start', {
            id: call.id,
            name: call.name,
            running: true,
            error: false,
            details: call.arguments,
          })
        }
        const outcomes = await executeToolCalls(
          scoped,
          response.toolCalls,
          {
            sessionId: entityKey(task.entity),
            requestId: entityKey(task.entity),
            parentTurn: task.turn,
            undo: this.options.undo,
            allowedTools: scoped.names(),
            botScope: true,
            entity: task.entity,
            sessionDir: sessionDirPath,
            askUser: (questions) => this.ask(task, questions, controller.signal),
          },
          controller.signal,
          4,
        )
        for (const outcome of outcomes) {
          if (outcome.name === 'screenshot') {
            consecutiveScreenshots++
            if (consecutiveScreenshots >= 6) {
              throw new Error('连续截图 6 次仍未执行其他操作，已停止以避免重复截图耗尽执行步数')
            }
          } else {
            consecutiveScreenshots = 0
          }
          if (outcome.error) {
            const signature = outcome.error.message.replace(/\d+/g, '#').slice(0, 120)
            if (signature === lastErrorSignature) {
              repeatedErrors++
              if (repeatedErrors >= 3) throw new Error(`同一错误连续出现 ${repeatedErrors} 次，已停止：${outcome.error.message}`)
            } else {
              lastErrorSignature = signature
              repeatedErrors = 1
            }
          } else {
            lastErrorSignature = ''
            repeatedErrors = 0
          }
          if (!outcome.error && (DESKTOP_ACTION_TOOLS.has(outcome.name) || BROWSER_ACTION_TOOLS.has(outcome.name))) {
            tailImages.length = 0
          }
          if (!outcome.error && isImageToolOutput(outcome.output)) {
            tailImages.push({
              caption: outcome.output.text,
              image: { type: 'image', ...outcome.output.image },
            })
            if (tailImages.length > 2) tailImages.shift()
          }
        }
        for (const outcome of outcomes) {
          const outcomeChanges = (outcome.changes as FileChangePreview[] | undefined) ?? []
          const event = toolEvents.find((item) => item.id === outcome.id)
          if (event) {
            event.running = false
            event.error = Boolean(outcome.error) && !controller.signal.aborted
            if (outcome.error && !controller.signal.aborted) event.errorMessage = outcome.error.message
            else event.result = isImageToolOutput(outcome.output) ? outcome.output.text : outcome.output
            if (outcomeChanges.length) event.changes = outcomeChanges
          }
          for (const change of outcomeChanges) {
            if (!changes.some((item) => item.path === change.path && item.operation === change.operation)) {
              changes.push(change)
            }
          }
          const output = outcome.error ? `Error: ${outcome.error.message}` : serializeToolResult(outcome.output)
          task.onEvent?.('tool.result', {
            id: outcome.id,
            name: outcome.name,
            running: false,
            error: Boolean(outcome.error) && !controller.signal.aborted,
            details: outcome.error ? outcome.error.message : outcome.output,
            ...(outcomeChanges.length ? { changes: outcomeChanges } : {}),
          })
          void this.log(task.entity, {
            kind: 'tool',
            level: outcome.error ? 'error' : 'info',
            message: `${outcome.name} ${outcome.error ? '失败' : '完成'}`,
            data: {
              turn: task.turn,
              tool: outcome.name,
              callId: outcome.id,
              output: output.slice(0, 2000),
              ...(outcome.error ? { error: outcome.error.message } : {}),
              ...(outcomeChanges.length ? { changes: outcomeChanges } : {}),
            },
          })
          for (const change of outcomeChanges) {
            void this.log(task.entity, {
              kind: 'file',
              message: `${change.operation} ${change.path}`,
              data: { turn: task.turn, ...change },
            })
          }
          messages.push({
            role: 'tool',
            tool_call_id: outcome.id,
            content: output,
          })
        }
        turnMessages.push(assistantStoredMessage({
          from: `bot:${task.botId}`,
          to: task.origin,
          delegationId: task.delegationId,
          id: randomUUID(),
          text: response.content,
          turn: task.turn,
          toolEvents,
          fileChanges: changes,
        }))
        await replaceTurnMessages(task.entity, task.turn, turnMessages, sessionId)
      }

      if (!finished) throw new Error(`Bot 已达到 ${bot.maxSteps} 步执行上限`)
      content = result
      status = 'completed'
    } catch (error) {
      // 中止时优先用 abort 原因：fetch 抛出的 AbortError 文案不可读。
      content = controller.signal.aborted && controller.signal.reason instanceof Error
        ? controller.signal.reason.message
        : error instanceof Error ? error.message : String(error)
      status = controller.signal.aborted ? 'cancelled' : 'failed'
      if (task.userMessage) {
        const savedIds = new Set(turnMessages.flatMap(message => message.toolEvents ?? []).map(event => event.id))
        const unfinished = [...progressEvents.values()].filter(event => event.progress && !savedIds.has(event.id))
        for (const event of unfinished) {
          event.running = false
          event.error = status === 'failed'
          if (event.error) event.errorMessage = content
        }
        const failure = assistantStoredMessage({
          from: `bot:${task.botId}`,
          to: task.origin,
          delegationId: task.delegationId,
          id: randomUUID(),
          text: status === 'cancelled' ? content : `任务失败：${content}`,
          turn: task.turn,
          toolEvents: unfinished,
          fileChanges: [],
        })
        await replaceTurnMessages(task.entity, task.turn, [...(turnMessages.length ? turnMessages : [task.userMessage]), failure], sessionId).catch(() => undefined)
      }
      void this.log(task.entity, status === 'cancelled'
        ? {
            kind: 'notice',
            level: 'info',
            message: content ? `Bot 执行已取消：${content}` : 'Bot 执行已取消',
            data: { turn: task.turn },
          }
        : {
            kind: 'error',
            level: 'error',
            message: `Bot 执行失败：${content}`,
            data: { turn: task.turn, ...(timedOut ? { timedOut: true } : {}) },
          })
    } finally {
      // 失败或取消可能留下未配对的调用，下轮从落盘记录恢复。
      if (status !== 'completed' || task.module.createCli || task.module.definition.interactionType === 'stateless' ||
          activeSessionId(task.entity) !== sessionId || this.disposed) {
        this.contexts.delete(entityKey(task.entity))
      }
      clearTimeout(timer)
      task.signal?.removeEventListener('abort', abort)
      this.controllers.delete(entityKey(task.entity))
      this.notifyAt.delete(entityKey(task.entity))
      this.notifyCount.delete(entityKey(task.entity))
      clearDesktopSession(entityKey(task.entity))
      clearBrowserSession(entityKey(task.entity))
      // 后台委托没有直聊流订阅者，收尾时必须把已落盘的助手消息推给会话视图。
      // 用当前会话与用户消息双重校验，避免清空后的旧回合污染新视图。
      const currentSessionId = activeSessionId(task.entity)
      const storedMessages = await loadSessionMessages(task.entity).catch(() => [])
      if (
        currentSessionId && currentSessionId === activeSessionId(task.entity) &&
        (!sessionId || currentSessionId === sessionId) &&
        task.userMessage && storedMessages.some((message) => message.id === task.userMessage?.id)
      ) {
        for (const message of storedMessages) {
          if (message.turn === task.turn && message.role === 'assistant') {
            this.options.onMessage(task.entity, message)
          }
        }
      }
      setPendingQuestion(task.entity, null)
      setSessionStatus(task.entity, 'idle')
      this.options.onStatus(task.entity, 'idle')
      if (status === 'completed') {
        void this.log(task.entity, {
          kind: 'session',
          message: `第 ${task.turn} 轮完成`,
          data: { turn: task.turn },
        })
      }
      if (task.entity.kind === 'bot' && task.entity.executionId) await this.resetCli(task.entity)
      this.reportCompletion(task, status, content)
      if (!task.settled) {
        task.settled = true
        task.resolve({ status, content })
      }
    }
  }

  private reportCompletion(task: BotExecution, status: DelegationComplete['status'], content: string): void {
    if (task.entity.kind === 'bot' && task.entity.executionId) {
      this.options.onResult?.({ executionId: task.entity.executionId, botId: task.botId, content, status })
      return
    }
    if (task.origin !== 'agent' || !task.delegationId) return
    this.options.onDelegationComplete({
      botId: task.botId,
      botName: task.module.definition.name,
      taskId: task.entity.kind === 'bot' ? task.entity.taskId : undefined,
      delegationId: task.delegationId,
      status,
      ...(status === 'completed' ? { summary: task.entity.kind === 'bot' && task.entity.conversation ? content : content.slice(0, 1000) } : { error: content.slice(0, 1000) }),
      wakeAgent: task.wakeAgent,
      wakeSignal: task.wakeSignal,
      agentSessionId: task.agentSessionId,
    })
  }

  private ask(task: BotExecution, questions: AgentQuestion[], signal: AbortSignal): Promise<string[][]> {
    const pending = this.questionTail.then(() => this.askNow(task, questions, signal))
    this.questionTail = pending.then(() => undefined, () => undefined)
    return pending
  }

  private async askNow(task: BotExecution, questions: AgentQuestion[], signal: AbortSignal): Promise<string[][]> {
    signal.throwIfAborted()
    const questionId = `${entityKey(task.entity)}:${randomUUID()}`
    setSessionStatus(task.entity, 'waiting_user')
    setPendingQuestion(task.entity, { questionId, questions })
    this.options.onStatus(task.entity, 'waiting_user')
    void this.log(task.entity, {
      kind: 'question',
      message: questions.map((item) => item.question).join('；'),
      data: { turn: task.turn, questions },
    })
    this.options.onQuestion(task.entity, questionId, questions)
    return new Promise<string[][]>((resolve, reject) => {
      const onAbort = () => {
        this.questions.delete(questionId)
        setPendingQuestion(task.entity, null)
        reject(signal.reason instanceof Error ? signal.reason : new Error('Bot 已取消'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.questions.set(questionId, {
        entity: task.entity,
        resolve: (answers) => {
          signal.removeEventListener('abort', onAbort)
          setPendingQuestion(task.entity, null)
          setSessionStatus(task.entity, 'running')
          this.options.onStatus(task.entity, 'running')
          void this.log(task.entity, {
            kind: 'answer',
            message: answers.map((row) => row.join('、')).join('；'),
            data: { turn: task.turn, answers },
          })
          resolve(answers)
        },
        reject,
      })
    })
  }

  answer(questionId: string, answers: string[][]): boolean {
    const pending = this.questions.get(questionId)
    if (!pending) return false
    this.questions.delete(questionId)
    pending.resolve(answers)
    return true
  }

  cancelQuestion(questionId: string): boolean {
    const pending = this.questions.get(questionId)
    if (!pending) return false
    this.questions.delete(questionId)
    setPendingQuestion(pending.entity, null)
    // 取消提问 = 用户不想让这次 Bot 任务继续，按「取消」收尾而不是「失败」。
    if (pending.entity.kind === 'bot') {
      this.controllers.get(entityKey(pending.entity))?.abort(new Error('用户已取消'))
    }
    pending.reject(new Error('用户已取消'))
    return true
  }

  async cancelEntity(entity: SessionEntity): Promise<void> {
    if (entity.kind !== 'bot') return
    if (!entity.conversation && !entity.taskId && !entity.executionId) {
      const entities = new Map([...this.activeTasks.values(), ...this.waiting]
        .filter(task => task.botId === entity.id).map(task => [entityKey(task.entity), task.entity]))
      await Promise.all([...entities.values()].map(scope => this.cancelEntity(scope)))
      return
    }
    const running = this.activeTasks.get(entityKey(entity))
    this.controllers.get(entityKey(entity))?.abort(new Error('用户取消'))
    for (const [questionId, pending] of this.questions) {
      if (pending.entity.kind === 'bot' && entityKey(pending.entity) === entityKey(entity)) {
        this.questions.delete(questionId)
        setPendingQuestion(pending.entity, null)
        pending.reject(new Error('Bot 已取消'))
      }
    }
    setPendingQuestion(entity, null)
    for (let index = this.waiting.length - 1; index >= 0; index--) {
      const task = this.waiting[index]
      if (entityKey(task.entity) !== entityKey(entity)) continue
      this.waiting.splice(index, 1)
      if (!task.settled) {
        task.settled = true
        this.reportCompletion(task, 'cancelled', '已取消')
        task.resolve({ status: 'cancelled', content: '已取消' })
      }
    }
    if (running) await new Promise<void>(resolve => {
      const original = running.resolve
      if (running.settled) return resolve()
      running.resolve = result => { original(result); resolve() }
    })
    setSessionStatus(entity, 'idle')
    this.options.onStatus(entity, 'idle')
  }

  /** 释放指定会话的上下文和 CLI 连接。 */
  async resetCli(entity: SessionEntity): Promise<void> {
    if (entity.kind !== 'bot') return
    if (!entity.conversation && !entity.taskId && !entity.executionId) {
      await Promise.all([...new Set([...this.cliClients.keys(), ...this.contexts.keys()])].map(key => parseEntityKey(key))
        .filter((scope): scope is SessionEntity => scope?.kind === 'bot' && scope.id === entity.id)
        .map(scope => this.resetCli(scope)))
      return
    }
    this.contexts.delete(entityKey(entity))
    const client = this.cliClients.get(entityKey(entity))
    this.cliClients.delete(entityKey(entity))
    await client?.dispose()
  }

  async notifyProgress(entity: SessionEntity, message: string, wakeAgent = false): Promise<string> {
    const text = message.trim()
    if (!text) throw new Error('上报内容不能为空')
    if (entity.kind !== 'bot') throw new Error('只有 Bot 会话可以主动上报')
    if (entity.executionId) return '一次性执行只展示结果，不向主 Agent 上报'
    if (getSessionStatus(entity) !== 'running') return '当前 Bot 没有正在执行的消息，本次上报未送达'
    const now = Date.now()
    const last = this.notifyAt.get(entityKey(entity)) ?? 0
    if (now - last < NOTIFY_MIN_INTERVAL_MS) {
      const wait = Math.ceil((NOTIFY_MIN_INTERVAL_MS - (now - last)) / 1000)
      return `距上次上报不到 ${NOTIFY_MIN_INTERVAL_MS / 1000} 秒，请 ${wait} 秒后再试`
    }
    const count = this.notifyCount.get(entityKey(entity)) ?? 0
    if (count >= NOTIFY_MAX_PER_EXECUTION) return `本次执行上报次数已达上限（${NOTIFY_MAX_PER_EXECUTION}），未送达`
    this.notifyAt.set(entityKey(entity), now)
    this.notifyCount.set(entityKey(entity), count + 1)
    void this.log(entity, { kind: 'notice', message: text })
    const task = this.activeTasks.get(entityKey(entity))
    this.options.onProgress(entity, text, {
      wakeAgent,
      wakeSignal: task?.wakeSignal,
      agentSessionId: task?.agentSessionId,
      delegationId: task?.delegationId,
    })
    return '已上报给主 Agent'
  }

  private async log(
    entity: SessionEntity,
    entry: Parameters<typeof appendSessionLog>[1],
  ): Promise<void> {
    const stored = await appendSessionLog(entity, entry)
    if (stored) this.options.onLog?.(entity, stored)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const scopes = [...new Map([...this.activeTasks.values(), ...this.waiting].map(task => [entityKey(task.entity), task.entity])).values()]
    await Promise.all(scopes.map(entity => this.cancelEntity(entity)))
    for (const controller of this.controllers.values()) controller.abort(new Error('Bot 服务已停止'))
    for (const pending of this.questions.values()) pending.reject(new Error('Bot 服务已停止'))
    this.questions.clear()
    for (const task of this.waiting) {
      if (task.settled) continue
      task.settled = true
      task.resolve({ status: 'cancelled', content: 'Bot 服务已停止' })
    }
    this.waiting.length = 0
    const clients = [...this.cliClients.values()]
    this.cliClients.clear()
    this.contexts.clear()
    await Promise.all(clients.map(client => client.dispose()))
  }

  private createScopedRegistry(bot: BotDefinition, customTools: BotToolDefinition[], reportProgress?: (id: string, text: string) => Promise<void>): ToolRegistry {
    const scoped = new ToolRegistry()
    const names = this.options.registry.expandNames(bot.tools)
    const customNames = new Set(customTools.map((tool) => tool.name))
    for (const name of names) {
      if (MAIN_ONLY_TOOLS.has(name) || customNames.has(name)) continue
      const tool = this.options.registry.get(name)
      if (tool) scoped.register(tool)
    }
    const dataDir = userBotDataDir(bot.id)
    for (const tool of customTools) {
      if (!names.includes(tool.name)) continue
      scoped.register({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        execute: (args, context) => {
          const botContext: BotToolContext = {
            ...context,
            reportProgress: context.toolCallId && reportProgress
              ? (text) => reportProgress(context.toolCallId!, text)
              : undefined,
            bot: { id: bot.id, dataDir },
            callTool: (name, callArgs) => {
              if (!names.includes(name)) throw new Error(`Bot 无权调用工具：${name}`)
              return scoped.execute(name, callArgs, { ...context, allowedTools: scoped.names() })
            },
          }
          return tool.execute(args, botContext)
        },
      })
    }
    return scoped
  }

}
