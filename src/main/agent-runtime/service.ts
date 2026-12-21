import { createAgentChannel, type AgentChannel } from './channel.js'
import { createAgentCore, type AgentCore } from './core.js'
import type { ClientMessage, ServerMessage } from './protocol.js'
import type { FileUndoHooks } from './tools/types.js'
import { complete, type LlmConfig } from './llm/client.js'
import { toPlainText } from './llm/content-adapter.js'
import { AGENT_SESSION_ID } from './agent/runtime.js'
import type { SessionMessage } from './agent/session.js'
import { SessionCoordinator } from './sessions/session-coordinator.js'
import { readSessionLogs, flushSessionLogs } from './session-log.js'
import { readSessionTrace, flushSessionTrace } from './trace-log.js'
import {
  entityKey,
  type EntitySessionSnapshot,
  type SessionEntity,
  type SessionLogEntry,
  type SessionSummary,
  type AgentSessionHistoryItem,
} from '../../shared/session.js'
import { parseEntityKey } from '../../shared/session.js'
import { botConversations, sessionSnapshot, sessionSummary, listBotTasks, createBotExecution, botTaskEntity, deleteBotTask, onBotTasksChanged, listAgentSessionHistory, restoreAgentSession, activeSessionId } from '../storage/session-store.js'
import { findBotModule } from './services/bot-service.js'
import type { BotTaskSummary } from '../../shared/task-protocol.js'
import type { ContextMessage, ContextSnapshot, TraceRecord } from '../../shared/types.js'

export interface AgentServiceOptions {
  onEvent: (message: ServerMessage) => void;
  fileUndo?: FileUndoHooks;
  getLlmConfig?: () => Promise<LlmConfig | null>;
}

export interface AgentService {
  agentHistory(): Promise<AgentSessionHistoryItem[]>;
  restoreAgentSession(sessionId: string): Promise<void>;
  prepareBot(botId: string, title: string): Promise<SessionEntity>;
  listTasks(): Promise<BotTaskSummary[]>;
  deleteTask(taskId: string): Promise<void>;
  send(message: ClientMessage): void;
  sessionSnapshot(entityKey: string): Promise<EntitySessionSnapshot>;
  listSessions(): Promise<SessionSummary[]>;
  readTrace(entityKey: string): Promise<TraceRecord[]>;
  readLogs(entityKey: string, limit?: number): Promise<SessionLogEntry[]>;
  clearSession(entityKey: string): Promise<string>;
  /** 指定实体的上下文投影（输入坞「查看当前上下文」） */
  contextSnapshot(entityKey: string): Promise<ContextSnapshot>;
  /** 只读上下文的一次性解释，不进入会话或工具循环。 */
  analyzeSelection(entityKey: string, text: string, signal: AbortSignal, question?: string): Promise<string>;
  recheckSchedule(): void;
  dispose(): Promise<void>;
}

const CONTEXT_VIEW_MAX_TOKENS = 32000

type RuntimeToolCall = { id?: string; function?: { name?: string; arguments?: string } }

function toContextMessage(message: SessionMessage): ContextMessage {
  const text = toPlainText(message.content)
  const base = {
    ...(message.turn !== undefined ? { turn: message.turn } : {}),
    text,
    ...(message.internalEvent ? { internal: true, label: '应用通知' } : {}),
  }
  if (message.role === 'system' || message.role === 'user' || message.role === 'tool') {
    return {
      role: message.role,
      ...base,
      ...(message.role === 'tool' && message.tool_call_id ? { toolCallId: message.tool_call_id } : {}),
    }
  }
  const calls = ((message.tool_calls as RuntimeToolCall[] | undefined) ?? []).map(
    (call) => `${call.function?.name ?? 'unknown'}(${call.function?.arguments ?? ''})`,
  )
  return {
    role: 'assistant',
    ...base,
    ...(calls.length ? { toolCalls: calls } : {}),
  }
}

function parseEntity(value: string): SessionEntity {
  const entity = parseEntityKey(value)
  if (!entity) throw new Error(`无效的会话实体：${value}`)
  return entity
}

export function createAgentService(options: AgentServiceOptions): AgentService {
  const ready = listBotTasks()
  let core!: AgentCore
  let channel: AgentChannel | null = null
  let disposed = false
  let changingAgentSession = false
  const stopTaskEvents = onBotTasksChanged((entity, deleted) => {
    options.onEvent({ type: 'task.changed', sessionId: entityKey(entity), payload: { deleted } })
  })

  const lifecycle = new SessionCoordinator({
    cancelActive: async (entity, reason) => {
      await channel?.cancelEntity(entity)
      await core.bots.resetCli(entity)
      void reason
    },
    onCleared: (entity, sessionId) => channel?.emitCleared(entity, sessionId),
  })

  const emitSession = (type: string, entity: SessionEntity, payload: Record<string, unknown>) => {
    options.onEvent({ type, sessionId: entityKey(entity), payload: { entity, ...payload } })
  }

  core = createAgentCore({
    fileUndo: options.fileUndo,
    getLlmConfig: options.getLlmConfig,
    onBotStatus: (entity, status) => emitSession('session.changed', entity, { status }),
    onBotMessage: (entity, message) => emitSession('session.message', entity, { message }),
    onBotQuestion: (entity, questionId, questions) => emitSession('session.question', entity, { questionId, questions }),
    onBotLog: (entity, entry) => emitSession('session.log', entity, { entry }),
    onBotResult: (result) => options.onEvent({ type: 'bot.result', payload: { result } }),
    onBotProgress: (entity, notice, policy) => {
      channel?.notifyAgent({
        ...policy,
        content: `【Bot ${entityKey(entity)}】进度：${notice}`,
        from: entity.kind === 'bot' ? `bot:${entity.id}` : 'system',
      })
    },
    onDelegationComplete: (payload) => {
      const head = payload.status === 'completed'
        ? `【Bot ${payload.botName}】委托完成`
        : `【Bot ${payload.botName}】委托${payload.status === 'cancelled' ? '取消' : '失败'}`
      const body = payload.status === 'completed' ? (payload.summary ?? '无结果') : (payload.error ?? '无结果')
      channel?.notifyAgent({
        ...payload,
        content: `${head}（委托 ${payload.delegationId}${payload.taskId ? '，任务 ' + payload.taskId : ''}）：\n${body}`,
        from: `bot:${payload.botId}`,
      })
    },
  })

  channel = createAgentChannel(
    core,
    options.onEvent,
    options.getLlmConfig ?? (async () => null),
    lifecycle,
  )
  core.setScheduleHandler(async (task) => {
    channel?.fireScheduled(task)
    return '已排队'
  })
  core.scheduler.initialize()
  // 会话目录恢复和事件订阅完成后再启动后台脚本。
  void ready.then(() => { if (!disposed) core.backgrounds.start() }).catch(error => {
    options.onEvent({ type: 'agent.error', error: { code: 'BOT_BACKGROUND_START_FAILED', message: String(error) } })
  })

  return {
    async prepareBot(botId, title) {
      await ready
      const module = await findBotModule(botId)
      if (!module) throw new Error(`找不到 Bot：${botId}`)
      const entity = await createBotExecution(module.definition, title)
      return entity
    },
    async agentHistory() { await ready; return listAgentSessionHistory() },
    async restoreAgentSession(sessionId) {
      await ready
      if (changingAgentSession) throw new Error('正在切换会话，请稍后重试')
      changingAgentSession = true
      try {
        await channel!.withIdleAgent(async () => {
          const entity: SessionEntity = { kind: 'agent' }
          if (activeSessionId(entity) === sessionId) return
          lifecycle.noteUserMessage(entity)
          await Promise.all([flushSessionLogs(entity), flushSessionTrace(entity)])
          await restoreAgentSession(sessionId)
          channel!.emitAgentRestored(sessionId)
        })
      } finally { changingAgentSession = false }
    },
    listTasks: async () => { await ready; return listBotTasks() },
    async deleteTask(taskId) {
      await ready
      const entity = await botTaskEntity(taskId)
      await channel?.cancelEntity(entity)
      await core.bots.resetCli(entity)
      await Promise.all([flushSessionLogs(entity), flushSessionTrace(entity)])
      await deleteBotTask(entity)
    },
    send: (message) => { void ready.then(() => channel?.send(message)).catch(error => options.onEvent({ type: 'agent.error', requestId: message.requestId, error: { code: 'TASK_LOAD_FAILED', message: String(error) } })) },
    sessionSnapshot: async (key) => { await ready; return sessionSnapshot(parseEntity(key)) },
    async listSessions(): Promise<SessionSummary[]> {
      await ready
      const tasks = await listBotTasks()
      return [
        sessionSummary({ kind: 'agent' }),
        ...botConversations().map(sessionSummary),
        ...tasks.map((task) => sessionSummary({ kind: 'bot', id: task.botId, taskId: task.id })),
      ]
    },
    readTrace: async (key) => { await ready; return readSessionTrace(parseEntity(key)) },
    readLogs: async (key, limit) => { await ready; return readSessionLogs(parseEntity(key), limit) },
    async clearSession(key) {
      await ready
      const entity = parseEntity(key)
      if (entity.kind !== 'agent') return lifecycle.clearNow(entity, 'manual')
      if (changingAgentSession) throw new Error('正在切换会话，请稍后重试')
      changingAgentSession = true
      try { return await lifecycle.clearNow(entity, 'manual') }
      finally { changingAgentSession = false }
    },
    async analyzeSelection(key, text, signal, question) {
      await ready
      if (!text.trim()) throw new Error('请先选中要分析的文本')
      const entity = parseEntity(key)
      const config = await options.getLlmConfig?.()
      if (!config) throw new Error('请先配置可用的模型')
      const source = entity.kind === 'bot'
        ? (await core.bots.previewContext(entity.id, entity)).messages
        : await core.agent.previewMessages(AGENT_SESSION_ID, config)
      // 独立副本保留附件；工具历史改为文本，兼容无工具定义及执行中的未完成调用。
      const messages = structuredClone(source).map((message) => {
        if (message.role === 'tool') {
          return { role: 'user', content: `【工具结果 ${message.tool_call_id ?? ''}】\n${toPlainText(message.content)}` }
        }
        if (!message.tool_calls?.length) return message
        const calls = toContextMessage(message).toolCalls?.join('\n') ?? ''
        const content = Array.isArray(message.content) ? message.content : [{ type: 'text' as const, text: message.content ?? '' }]
        return { role: message.role, content: [...content, { type: 'text' as const, text: `【历史工具调用】\n${calls}` }] }
      })
      messages.push({ role: 'user', content: question?.trim() ? `${question}\n\n选中内容：\n${text}` : `请解释以下内容：${text}` })
      signal.throwIfAborted()
      const result = await complete(config, messages, [], signal)
      return result.content
    },
    async contextSnapshot(key: string): Promise<ContextSnapshot> {
      await ready
      const entity = parseEntity(key)
      const preview = entity.kind === 'bot'
        ? await core.bots.previewContext(entity.id, entity)
        : {
            tools: core.agent.tools().map(({ name, description }) => ({ name, description })),
            messages: await core.agent.previewMessages(AGENT_SESSION_ID,
              (await options.getLlmConfig?.()) ?? { url: '', apiKey: '', model: '' }),
          }
      const { tools, messages: source } = preview
      const notice = 'notice' in preview ? preview.notice : undefined
      const cliRequests = 'cliRequests' in preview ? preview.cliRequests : undefined
      const maxChars = CONTEXT_VIEW_MAX_TOKENS * 4
      const messages: ContextMessage[] = []
      let used = 0
      for (const message of source) {
        const item = toContextMessage(message)
        const cliRequest = item.role === 'user' && item.turn !== undefined
          ? cliRequests?.find(request => request.turn === item.turn)
          : undefined
        if (cliRequest) {
          item.text = cliRequest.prompt
          item.cliCwd = cliRequest.cwd
        }
        const cost = item.text.length + (item.cliCwd?.length ?? 0) + (item.toolCalls?.join('').length ?? 0)
        if (used + cost > maxChars) {
          const remain = Math.max(0, maxChars - used)
          messages.push({
            ...item,
            text: `${item.text.slice(0, remain)}…（已截断）`,
            toolCalls: remain > 0 ? item.toolCalls : undefined,
          })
          return { messages, tools, notice, truncated: true }
        }
        used += cost
        messages.push(item)
      }
      return { messages, tools, notice, truncated: false }
    },
    recheckSchedule: () => { core.scheduler.recheck(); core.backgrounds.recheck() },
    dispose: () => {
      if (disposed) return core.dispose()
      disposed = true
      stopTaskEvents()
      channel?.dispose('agent service disposed')
      lifecycle.dispose()
      return core.dispose()
    },
  }
}
