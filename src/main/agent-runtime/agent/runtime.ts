import { randomUUID } from 'node:crypto'
import { ToolRegistry, FileUndoHooks, isImageToolOutput } from '../tools/types.js'
import { BROWSER_ACTION_TOOLS, clearBrowserSession } from '../tools/browser-tools.js'
import { AgentSession, SessionMessage } from './session.js'
import { executeToolCalls } from './tool-scheduler.js'
import { streamComplete, complete, LlmConfig, type TailImage } from '../llm/client.js'
import { toPlainText, toUserContent } from '../llm/content-adapter.js'
import { extractAttachments } from '../llm/attachment-extractor.js'
import { AGENT_SYSTEM_PROMPT, buildToolIndexBlock } from './system-prompt.js'
import { buildBotCatalogBlock, buildPreferenceBlock } from './system-blocks.js'
import { storedMessagesToSessionMessages, userStoredMessage, assistantStoredMessage } from './transcript.js'
import { AgentQuestion, WsAttachment } from '../protocol.js'
import { PERSONALITY_PRESETS } from '../../../shared/agent-protocol.js'
import { listMemories } from '../services/memory/memory-store.js'
import { loadBots } from '../services/bot-service.js'
import { appendSessionMessages, activeSessionId, ensureSession, loadSessionMessages, replaceTurnMessages } from '../../storage/session-store.js'
import { appendSessionLog } from '../session-log.js'
import { entityKey } from '../../../shared/session.js'
import { sessionDir } from '../../storage/paths.js'
import { SESSION_CONFIG } from '../sessions/config.js'
import type { ChatAttachmentMeta, FileChangePreview, MessageParticipant, StoredMessage, ToolEvent } from '../../../shared/chat.js'
import type { SessionEntity } from '../../../shared/session.js'

/** 主 Agent 的固定 runtime 会话 id；协议里的实体 key 也是 `agent`。 */
export const AGENT_SESSION_ID = 'agent'
export const DEFAULT_SESSION_ID = AGENT_SESSION_ID

/**
 * 主 Agent 回合的最大步数（一轮「LLM 调用 + 工具执行」算一步，每步工具并行上限 4）。
 * 用户回合与自动/内部回合共用；跑满不报错：以流式兜底文案收尾，提示用户发「继续」接续。
 */
export const MAX_STEPS_PER_TURN = 100

const AGENT_ENTITY: SessionEntity = { kind: 'agent' }

export interface AgentTurnOptions {
  clientMessageId?: string
  storedAttachments?: ChatAttachmentMeta[]
  entity?: SessionEntity
  /** 消费已追加的内部通知，不重复构造输入消息。 */
  resumeInternal?: boolean
  wakeSignal?: AbortSignal
}

export class AgentRuntime {
  private readonly sessions = new Map<string, AgentSession>()
  constructor(private readonly registry: ToolRegistry, private readonly undo?: FileUndoHooks) {}

  session(id: string) {
    let value = this.sessions.get(id)
    if (!value) {
      value = new AgentSession(id)
      this.sessions.set(id, value)
    }
    return value
  }

  async chat(
    sessionId: string,
    message: string,
    attachments: WsAttachment[],
    config: LlmConfig,
    onEvent: (type: string, payload: Record<string, unknown>) => void,
    signal: AbortSignal,
    askUser?: (questions: AgentQuestion[]) => Promise<string[][]>,
    origin: 'user' | 'internal' = 'user',
    maxSteps = MAX_STEPS_PER_TURN,
    options: AgentTurnOptions = {},
  ): Promise<string> {
    const session = this.session(sessionId)
    const entity = options.entity ?? AGENT_ENTITY
    return session.runExclusive(async () => {
      signal.throwIfAborted()
      if (options.resumeInternal && origin !== 'internal') throw new Error('只有内部回合可以消费已有通知')
      // 会话为空时从当前会话原文重建；不再依赖渲染层 history，也没有归档边界。
      if (session.turn === 0 && !session.messages.some((item) => item.role !== 'system')) {
        const stored = await loadSessionMessages(entity)
        const replay = storedMessagesToSessionMessages(stored)
        for (const item of replay) {
          if (item.role === 'system') continue
          session.messages.push(item)
        }
        session.turn = Math.max(0, ...replay.map((item) => item.turn ?? 0))
        session.prefixDirty = true
      }

      await this.rebuildPrefixIfNeeded(session, config)
      signal.throwIfAborted()

      session.turn += 1
      session.step = 0
      const turn = session.turn
      const traceSessionId = activeSessionId(entity) ?? undefined
      session.append('turn/start', { message })
      onEvent('turn.start', { turn })

      const storedAttachments = options.storedAttachments ?? []
      const turnMessages: StoredMessage[] = []
      if (!options.resumeInternal) {
        const userStored = userStoredMessage({
          from: origin === 'internal' ? 'system' : 'user',
          to: 'agent',
          id: options.clientMessageId ?? randomUUID(),
          text: message,
          turn,
          attachments: storedAttachments,
          origin: origin === 'internal' ? 'agent' : 'user',
          internalEvent: origin === 'internal',
        })
        turnMessages.push(userStored)
        onEvent('session.message', { message: userStored })
      }

      try {
        await extractAttachments(attachments, signal)
        if (!options.resumeInternal) {
          const userMessage: SessionMessage = {
            role: 'user',
            content: origin === 'internal' ? message : toUserContent(message, attachments),
            turn,
            at: Date.now(),
            ...(origin === 'internal' ? { internalEvent: true } : {}),
          }
          session.messages.push(userMessage)
        }

        // 截图只作为本轮请求尾部附注，不把图片数据写入历史与日志。
        const tailImages: TailImage[] = []
        for (let iteration = 1; iteration <= maxSteps; iteration++) {
          signal.throwIfAborted()
          session.step = iteration
          session.append('step/start')
          onEvent('step.start', { turn, step: iteration })

          const modelMessages = session.messages
          // 自动/内部回合与用户回合使用同一套工具，只有 userTurnOnly / internalOnly 的可见性差异。
          const expanded = this.registry.definitions(origin === 'internal', origin === 'user', session.activatedTools)
          const tools = expanded.map((tool) => ({ type: 'function', function: tool }))
          const availableTools = new Set(expanded.map((tool) => tool.name))
          const response = await streamComplete(
            config,
            modelMessages,
            tools,
            signal,
            (text) => onEvent('llm.token', { text }),
            { kind: 'session', entity, turn, ...(traceSessionId ? { sessionId: traceSessionId } : {}) },
            tailImages,
          )

          session.messages.push({
            role: 'assistant',
            content: response.content,
            turn,
            at: Date.now(),
            ...(response.toolCalls.length
              ? { tool_calls: response.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
              : {}),
          })
          if (response.content) session.append('assistant/message', { content: response.content })

          const toolEvents: ToolEvent[] = response.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            running: true,
            error: false,
            parameters: call.arguments,
          }))
          const changes: FileChangePreview[] = []

          if (!response.toolCalls.length) {
            const trimmed = response.content.trim()
            const silent = origin === 'internal' && (!trimmed || /^NO_ACTION\b/i.test(trimmed))
            if (silent) {
              // 自动回合静默收口：不把 NO_ACTION/空回复留在上下文与界面里
              session.messages.pop()
              await replaceTurnMessages(entity, turn, turnMessages, traceSessionId)
              session.append('step/end', { reason: 'silent' })
              onEvent('step.end', { reason: 'silent' })
              session.append('turn/end', { reason: 'silent' })
              onEvent('turn.end', { reason: 'silent' })
              return ''
            }
            turnMessages.push(assistantStoredMessage({
              from: 'agent',
              to: 'user',
              id: randomUUID(),
              text: response.content,
              turn,
              toolEvents: [],
              fileChanges: [],
            }))
            await replaceTurnMessages(entity, turn, turnMessages, traceSessionId)
            session.append('step/end', { reason: 'completed' })
            onEvent('step.end', { reason: 'completed' })
            session.append('turn/end', { reason: 'completed' })
            onEvent('turn.end', { reason: 'completed' })
            return response.content
          }

          const activeId = activeSessionId(entity)
          const results = await executeToolCalls(
            this.registry,
            response.toolCalls,
            {
              sessionId,
              requestId: '',
              parentTurn: turn,
              automaticTurn: origin === 'internal',
              userMessage: origin === 'user' ? message : undefined,
              wakeSignal: options.wakeSignal,
              askUser,
              undo: this.undo,
              availableTools,
              entity,
              ...(activeId ? { sessionDir: sessionDir(entity, activeId) } : {}),
              activateTools: (names) => {
                const loaded = names.filter((name) => this.registry.get(name)?.lazy)
                for (const name of loaded) {
                  session.activatedTools.add(name)
                  availableTools.add(name)
                }
                return loaded
              },
            },
            signal,
            4,
            onEvent,
          )

          for (const result of results) {
            if (!result.error && BROWSER_ACTION_TOOLS.has(result.name)) tailImages.length = 0
            if (!result.error && isImageToolOutput(result.output)) {
              tailImages.push({ caption: result.output.text, image: { type: 'image', ...result.output.image } })
              if (tailImages.length > 2) tailImages.shift()
            }
            const resultChanges = (result.changes as FileChangePreview[] | undefined) ?? []
            const event = toolEvents.find((item) => item.id === result.id)
            if (event) {
              event.running = false
              event.error = Boolean(result.error)
              if (result.error) event.errorMessage = result.error.message
              else event.result = isImageToolOutput(result.output) ? result.output.text : result.output
              if (resultChanges.length) event.changes = resultChanges
            }
            for (const change of resultChanges) {
              if (!changes.some((item) => item.path === change.path && item.operation === change.operation)) {
                changes.push(change)
              }
            }
            session.messages.push({
              role: 'tool',
              content: result.error ? `Error: ${result.error.message}` : serializeToolResult(result.output),
              tool_call_id: result.id,
              turn,
              at: Date.now(),
            })
            const output = result.error ? result.error.message : serializeToolResult(result.output)
            void appendSessionLog(entity, {
              kind: 'tool',
              level: result.error ? 'error' : 'info',
              message: `${result.name} ${result.error ? '失败' : '完成'}`,
              data: {
                turn,
                tool: result.name,
                callId: result.id,
                output: output.slice(0, 2000),
                ...(result.error ? { error: result.error.message } : {}),
                ...(resultChanges.length ? { changes: resultChanges } : {}),
              },
            }).then((entry) => {
              if (entry) onEvent('session.log', { entity: entityKey(entity), entry })
            })
            for (const change of resultChanges) {
              void appendSessionLog(entity, {
                kind: 'file',
                message: `${change.operation} ${change.path}`,
                data: { turn, path: change.path, operation: change.operation, additions: change.additions, deletions: change.deletions },
              }).then((entry) => {
                if (entry) onEvent('session.log', { entity: entityKey(entity), entry })
              })
            }
          }

          turnMessages.push(assistantStoredMessage({
            from: 'agent',
            to: 'user',
            id: randomUUID(),
            text: response.content,
            turn,
            toolEvents,
            fileChanges: changes,
          }))
          await replaceTurnMessages(entity, turn, turnMessages, traceSessionId)
          session.append('step/end', { reason: 'tool_calls' })
          onEvent('step.end', { reason: 'tool_calls' })
        }

        const fallback = `\n\n（已达到本轮最大步数 ${maxSteps} 步，先在这里收尾，上述文件改动均已生效。任务未完可发「继续」接着做。）`
        onEvent('llm.token', { text: fallback })
        session.messages.push({ role: 'assistant', content: fallback, turn, at: Date.now() })
        session.append('assistant/message', { content: fallback })
        turnMessages.push(assistantStoredMessage({
          from: 'agent',
          to: 'user',
          id: randomUUID(),
          text: fallback,
          turn,
          toolEvents: [],
          fileChanges: [],
        }))
        session.append('turn/end', { reason: 'max_steps' })
        onEvent('turn.end', { reason: 'max_steps' })
        return fallback
      } catch (error) {
        if (!signal.aborted) {
          const text = error instanceof Error ? error.message : String(error)
          turnMessages.push(assistantStoredMessage({
            from: 'agent',
            to: 'user',
            id: randomUUID(),
            text: `请求失败：${text}`,
            turn,
            toolEvents: [],
            fileChanges: [],
          }))
        }
        throw error
      } finally {
        await replaceTurnMessages(entity, turn, turnMessages, traceSessionId)
      }
    })
  }

  /**
   * 向主 Agent 当前会话追加一条内部通知（Bot 结果、定时事件等）。
   * 经 runExclusive 在回合结束后写入，避免打断进行中的工具循环。
   */
  async appendInternalEvent(
    content: string,
    noticeId?: string,
    source: { from: MessageParticipant; delegationId?: string; expectedSessionId?: string } = { from: 'system' },
  ): Promise<StoredMessage | null> {
    if (source.expectedSessionId && activeSessionId(AGENT_ENTITY) !== source.expectedSessionId) return null
    const session = this.session(AGENT_SESSION_ID)
    const expectedSessionId = source.expectedSessionId ?? await ensureSession(AGENT_ENTITY)
    return session.runExclusive(async () => {
      // 排队期间可能已经清空会话，旧通知不能写入新目录或旧 runtime 上下文。
      if (activeSessionId(AGENT_ENTITY) !== expectedSessionId) return null
      // 重启后 Bot 通知可能先于下一条用户消息到达：先把磁盘上下文补进 runtime，
      // 否则这条通知会让后续 chat 误以为会话已有内容而跳过回放。
      if (session.turn === 0 && !session.messages.some((item) => item.role !== 'system')) {
        const history = await loadSessionMessages(AGENT_ENTITY)
        const replay = storedMessagesToSessionMessages(history)
        for (const item of replay) {
          if (item.role === 'system') continue
          session.messages.push(item)
        }
        session.turn = Math.max(0, ...replay.map((item) => item.turn ?? 0))
        session.prefixDirty = true
      }
      const turn = session.turn
      const stored: StoredMessage = {
        id: noticeId ?? randomUUID(),
        from: source.from,
        to: 'agent',
        ...(source.delegationId ? { delegationId: source.delegationId } : {}),
        role: 'user',
        content,
        turn,
        at: Date.now(),
        origin: 'agent',
        internalEvent: true,
      }
      session.messages.push({
        role: 'user',
        content,
        turn,
        at: Date.now(),
        internalEvent: true,
      })
      await appendSessionMessages(AGENT_ENTITY, [stored], expectedSessionId)
      return stored
    })
  }

  private async rebuildPrefixIfNeeded(session: AgentSession, config: LlmConfig) {
    const preferences = await listMemories('preference')
    const bots = await loadBots()
    const custom = (config.systemPrompt || config.usageRules || config.personality)
      ? [
          config.systemPrompt,
          config.usageRules ? `使用规范：\n${config.usageRules}` : '',
          `当前性格：${PERSONALITY_PRESETS[config.personality ?? 'humor'] ?? PERSONALITY_PRESETS.humor}`,
        ].filter(Boolean).join('\n\n')
      : ''
    const blocks = [
      AGENT_SYSTEM_PROMPT,
      buildToolIndexBlock(this.registry.lazyIndex()),
      custom,
      session.compactSummary ? session.compactSummary : '',
      buildBotCatalogBlock(bots),
      buildPreferenceBlock(preferences),
    ]
    const messages = blocks.filter(Boolean)
    const signature = messages.join('\u0000')
    if (!session.prefixDirty && session.prefixSignature === signature) return
    for (let index = session.messages.length - 1; index >= 0; index--) {
      if (session.messages[index].role === 'system') session.messages.splice(index, 1)
    }
    session.messages.unshift(...messages.map((content) => ({ role: 'system', content })))
    session.prefixSignature = signature
    session.prefixDirty = false
  }

  reset(sessionId: string) {
    clearBrowserSession(sessionId)
    this.sessions.delete(sessionId)
  }

  async previewMessages(sessionId: string, config: LlmConfig): Promise<SessionMessage[]> {
    const session = this.session(sessionId)
    const snapshot = () => session.messages.map((message) => ({ ...message }))
    const hasConversation = () => session.messages.some((message) => message.role !== 'system')
    if (!hasConversation()) {
      const stored = await loadSessionMessages(AGENT_ENTITY)
      const replay = storedMessagesToSessionMessages(stored)
      if (replay.length) {
        for (const item of replay) {
          if (item.role === 'system') continue
          session.messages.push(item)
        }
        session.turn = Math.max(0, ...replay.map((item) => item.turn ?? 0))
        session.prefixDirty = true
      }
    }
    if (hasConversation()) {
      return session.runExclusive(async () => {
        await this.rebuildPrefixIfNeeded(session, config)
        return snapshot()
      })
    }
    return session.runExclusive(async () => {
      if (hasConversation()) return snapshot()
      await this.rebuildPrefixIfNeeded(session, config)
      return snapshot()
    })
  }

  async compact(sessionId: string, config: LlmConfig): Promise<string> {
    const session = this.session(sessionId)
    return session.runExclusive(async () => {
      if (!session.messages.length) return '当前会话没有可压缩的上下文。'
      const source = session.messages
        .filter((message) => message.role !== 'system' && !message.internalEvent)
        .map((message) => `${message.role}: ${toPlainText(message.content)}`)
        .join('\n')
      if (!source.trim()) return '当前会话没有可压缩的参与者对话。'
      const response = await complete(
        config,
        [
          { role: 'system', content: '你是会话上下文压缩器。只摘要参与者对话中的事实、用户目标、已确认决定、实际文件改动和待办事项。不要摘要或改写系统下发的角色设定、行为约束、使用规范或其他系统消息；这些内容由系统提示词负责。只输出摘要。' },
          { role: 'user', content: source },
        ],
        [],
        new AbortController().signal,
        { kind: 'session', entity: AGENT_ENTITY, turn: session.turn },
      )
      const summary = response.content.trim()
      if (!summary) throw new Error('压缩器返回了空摘要')
      session.compactSummary = `以下是此前会话的压缩摘要：\n${summary}`
      session.messages.splice(0, session.messages.length)
      session.prefixDirty = true
      session.prefixSignature = undefined
      session.append('context/compact', { messageCount: session.messages.length, summary })
      return summary
    })
  }

  stats(sessionId: string) {
    const s = this.session(sessionId)
    const contextChars = s.messages.reduce(
      (total, message) => total + toPlainText(message.content).length,
      0,
    )
    const totalTokens = Math.ceil(contextChars / 4)
    const maxTokens = SESSION_CONFIG.contextWindow
    const compactEvents = s.events.filter((event) => event.type === 'context/compact')
    return {
      sessionId,
      messageCount: s.messages.length,
      eventCount: s.events.length,
      contextChars,
      totalTokens,
      maxTokens,
      usagePercent: Math.round((totalTokens / maxTokens) * 100),
      turn: s.turn,
      step: s.step,
      lastCompactionAt: compactEvents.at(-1)?.at ?? null,
    }
  }

  tools() {
    return this.registry.definitions(false, true, this.session(AGENT_SESSION_ID).activatedTools)
  }
}

function serializeToolResult(value: unknown): string {
  if (isImageToolOutput(value)) return value.text
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
