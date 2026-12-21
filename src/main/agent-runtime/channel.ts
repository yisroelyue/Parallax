import { randomUUID } from 'node:crypto'
import type { AgentCore } from './core.js'
import { sanitizeAttachments } from './llm/content-adapter.js'
import type { AgentPersonality, AgentQuestion, ClientMessage, ServerMessage } from './protocol.js'
import { reply } from './protocol.js'
import type { ScheduledTask } from './services/schedule-store.js'
import { markScheduledFired } from './services/schedule-store.js'
import type { LlmConfig } from './llm/client.js'
import { AGENT_SESSION_ID, MAX_STEPS_PER_TURN } from './agent/runtime.js'
import { appendSessionLog } from './session-log.js'
import { activeSessionId, ensureSession, getSessionStatus, loadSessionMessages, setPendingQuestion, setSessionStatus } from '../storage/session-store.js'
import { persistAttachments } from '../services/attachments.js'
import { entityKey, parseEntityKey, type SessionEntity } from '../../shared/session.js'
import type { ChatAttachmentMeta, MessageParticipant } from '../../shared/chat.js'
import type { BotNoticePolicy } from './bot/manager.js'
import type { SessionCoordinator } from './sessions/session-coordinator.js'
import { findBotModule } from './services/bot-service.js'
import { createBotExecution, botTaskEntity } from '../storage/session-store.js'

/** 挂起中的用户提问：cancel/断连时经 reject 唤醒卡在 await 上的工具 worker。 */
type PendingQuestion = {
  requestId: string
  entity: SessionEntity
  resolve: (value: string[][]) => void
  reject: (error: Error) => void
  cancel: () => void
}

type ActiveRequest = {
  controller: AbortController
  entity: SessionEntity
}

const INTERNAL_TURN_TIMEOUT_MS = 120_000

export type AgentEventSink = (message: ServerMessage) => void

export interface AgentChannel {
  /** 空闲时独占切换主会话，阻止用户输入、定时与通知回合交错。 */
  withIdleAgent<T>(work: () => Promise<T>): Promise<T>
  send(message: ClientMessage): void
  /** 取消某个实体当前所有进行中的请求（清空会话时调用） */
  cancelEntity(entity: SessionEntity): Promise<void>
  /** 清空成功后推给渲染层新会话 */
  emitCleared(entity: SessionEntity, sessionId: string): void
  /** 恢复旧主会话后重置模型缓存并通知界面重读。 */
  emitAgentRestored(sessionId: string): void
  fireScheduled(task: ScheduledTask): void
  /** 通知先落盘；需要唤醒时合并到主 Agent 的下一次空闲回合。 */
  notifyAgent(notice: BotNoticePolicy & { content: string; from: MessageParticipant }): void
  dispose(reason?: string): void
}

export function createAgentChannel(
  core: AgentCore,
  emit: AgentEventSink,
  getConfig: () => Promise<LlmConfig | null>,
  lifecycle: SessionCoordinator,
): AgentChannel {
  const active = new Map<string, ActiveRequest>()
  // 停止会先撤下 active；真正返回前仍禁止恢复历史，避免旧回合收尾覆盖新视图。
  const settlingAgentTurns = new Set<string>()
  const answers = new Map<string, PendingQuestion>()
  /** 用户主动取消的请求 → 收口说明：回合被中止后按「取消」收尾，而不是记成执行失败。 */
  const userCancelledRequests = new Map<string, string>()
  let questionTail: Promise<void> = Promise.resolve()
  let disposed = false
  let agentTransition: Promise<unknown> | null = null
  const scheduledQueue: ScheduledTask[] = []
  let scheduledTimer: ReturnType<typeof setTimeout> | null = null
  let wakeLifetime = new AbortController()
  let wakeTimer: ReturnType<typeof setTimeout> | null = null
  const pendingNotices = new Set<string>()
  let noticeWrites = 0

  function cancelWakes(): void {
    wakeLifetime.abort()
    wakeLifetime = new AbortController()
    pendingNotices.clear()
    if (wakeTimer) clearTimeout(wakeTimer)
    wakeTimer = null
  }

  function pumpWake(delay = 50): void {
    if (disposed || wakeTimer || !pendingNotices.size) return
    wakeTimer = setTimeout(() => {
      wakeTimer = null
      void runWake()
    }, delay)
  }

  function agentBusy(): boolean {
    return !!agentTransition || settlingAgentTurns.size > 0 || getSessionStatus({ kind: 'agent' }) !== 'idle'
      || [...active.values()].some(item => item.entity.kind === 'agent')
  }

  function notifyAgent(notice: BotNoticePolicy & { content: string; from: MessageParticipant }): void {
    if (disposed) return
    if (agentTransition) {
      const previous = notice.agentSessionId ?? activeSessionId({ kind: 'agent' })
      void agentTransition.catch(() => {}).then(() => {
        notifyAgent({ ...notice, ...(previous ? { agentSessionId: previous } : {}) })
      })
      return
    }
    const lifetime = wakeLifetime.signal
    noticeWrites++
    void (async () => {
      const entity: SessionEntity = { kind: 'agent' }
      const expectedSessionId = notice.agentSessionId ?? await ensureSession(entity)
      if (disposed) return
      const message = await core.agent.appendInternalEvent(notice.content, undefined, {
        from: notice.from,
        delegationId: notice.delegationId,
        expectedSessionId,
      })
      if (!message || disposed || activeSessionId(entity) !== expectedSessionId) return
      emit({ type: 'session.message', sessionId: 'agent', payload: { message } })
      if (notice.wakeAgent && !lifetime.aborted && !notice.wakeSignal?.aborted && message.id) {
        pendingNotices.add(message.id)
      }
    })().catch((error) => {
      if (!disposed) emit({ type: 'agent.error', sessionId: 'agent', error: { code: 'BOT_NOTICE_FAILED', message: String(error) } })
    }).finally(() => {
      noticeWrites--
      pumpWake()
    })
  }

  async function runWake(): Promise<void> {
    if (disposed || !pendingNotices.size) return
    if (noticeWrites || agentBusy()) {
      pumpWake(100)
      return
    }
    const entity: SessionEntity = { kind: 'agent' }
    const sessionDirectoryId = activeSessionId(entity)
    if (!sessionDirectoryId) { pendingNotices.clear(); return }
    pendingNotices.clear()
    const requestId = `wake-${randomUUID()}`
    settlingAgentTurns.add(requestId)
    const controller = new AbortController()
    active.set(requestId, { entity, controller })
    emitStatus(entity, 'running', true)
    const timer = setTimeout(() => controller.abort(new Error('通知处理超时')), INTERNAL_TURN_TIMEOUT_MS)
    try {
      const config = await getConfig()
      controller.signal.throwIfAborted()
      if (!config) throw new Error('模型配置不可用')
      if (activeSessionId(entity) !== sessionDirectoryId) return
      // 自动回合与用户回合使用同一套工具；lazy 工具同样经 load_tools 按需加载。
      await core.agent.chat(
        AGENT_SESSION_ID, '', [], config, () => undefined, controller.signal,
        makeAskUser(entity, controller, requestId, 'agent'), 'internal', MAX_STEPS_PER_TURN,
        { resumeInternal: true, wakeSignal: wakeLifetime.signal },
      )
      if (disposed || activeSessionId(entity) !== sessionDirectoryId) return
      const turn = core.agent.stats(AGENT_SESSION_ID).turn
      for (const message of await loadSessionMessages(entity)) {
        if (message.turn === turn && message.role === 'assistant') {
          emit({ type: 'session.message', sessionId: 'agent', payload: { message } })
        }
      }
    } catch (error) {
      if (!disposed && !controller.signal.aborted) {
        await appendSessionLog(entity, { kind: 'error', level: 'error', message: String(error) }).catch(() => undefined)
        emit({ type: 'agent.error', sessionId: 'agent', error: { code: 'BOT_WAKE_FAILED', message: String(error) } })
      }
    } finally {
      clearTimeout(timer)
      active.delete(requestId)
      settlingAgentTurns.delete(requestId)
      userCancelledRequests.delete(requestId)
      if (!disposed && activeSessionId(entity) === sessionDirectoryId) emitStatus(entity, 'idle', true)
      pumpWake()
      pumpScheduled(0)
    }
  }

  function entityOf(message: ClientMessage): SessionEntity | null {
    const key = 'sessionId' in message && typeof message.sessionId === 'string' ? message.sessionId : 'agent'
    return parseEntityKey(key)
  }

  function emitStatus(entity: SessionEntity, status: 'idle' | 'running' | 'waiting_user', automatic?: boolean): void {
    setSessionStatus(entity, status)
    emit({ type: 'session.changed', sessionId: entityKey(entity), payload: { entity, status, ...(automatic ? { automatic } : {}) } })
  }

  function makeAskUser(entity: SessionEntity, controller: AbortController, requestId: string, sessionId: string) {
    return (questions: AgentQuestion[]) => {
      const pending = questionTail.then(() => new Promise<string[][]>((resolve, reject) => {
        if (controller.signal.aborted) {
          reject(new Error('user question cancelled'))
          return
        }
        const questionId = `${entityKey(entity)}:${randomUUID()}`
        emitStatus(entity, 'waiting_user')
        setPendingQuestion(entity, { questionId, questions })
        const onAbort = () => {
          answers.delete(questionId)
          setPendingQuestion(entity, null)
          reject(new Error('user question cancelled'))
        }
        controller.signal.addEventListener('abort', onAbort, { once: true })
        answers.set(questionId, {
          requestId,
          entity,
          resolve: (value) => {
            controller.signal.removeEventListener('abort', onAbort)
            setPendingQuestion(entity, null)
            emitStatus(entity, 'running')
            resolve(value)
          },
          reject,
          cancel: () => controller.abort(new Error('cancelled')),
        })
        emit(reply('session.question', requestId, sessionId, { questionId, questions }))
      }))
      questionTail = pending.then(() => undefined, () => undefined)
      return pending
    }
  }

  async function persistIncomingAttachments(
    entity: SessionEntity,
    attachments: ReturnType<typeof sanitizeAttachments>,
  ): Promise<ChatAttachmentMeta[]> {
    if (!attachments.length) return []
    const key = entityKey(entity)
    const persisted = await persistAttachments(
      key,
      attachments.map((item) => ({
        id: item.id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        localPath: '',
        dataBase64: item.data,
      })),
    ).catch(() => [])
    const pathById = new Map(persisted.map((item) => [item.id, item.localPath]))
    const result: ChatAttachmentMeta[] = []
    for (const item of attachments) {
      const localPath = pathById.get(item.id)
      if (!localPath) continue
      result.push({
        id: item.id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        localPath,
        ...(item.width ? { width: item.width } : {}),
        ...(item.height ? { height: item.height } : {}),
      })
    }
    return result
  }

  async function handle(message: ClientMessage): Promise<void> {
    let sessionId = 'sessionId' in message && typeof message.sessionId === 'string' ? message.sessionId : 'agent'
    const payload = ('payload' in message ? message.payload : undefined) as Record<string, unknown> | undefined
    let entity = entityOf(message)
    try {
      if (message.type === 'hello') {
        return emit(reply('hello.ok', message.requestId, undefined, { protocolVersion: 1 }))
      }
      if (!entity) throw new Error(`无效的会话实体：${sessionId}`)
      if (entity.kind === 'agent' && agentTransition) throw new Error('正在切换历史会话，请稍后重试')

      if (message.type === 'chat.start') {
        if (entity.kind === 'agent') settlingAgentTurns.add(message.requestId)
        if (entity.kind === 'bot') {
          if (entity.taskId) await botTaskEntity(entity.taskId, entity.id)
          if (!entity.conversation && !entity.taskId && !entity.executionId) {
            const module = await findBotModule(entity.id)
            if (!module) throw new Error(`找不到 Bot：${entity.id}`)
            entity = await createBotExecution(module.definition, String(payload?.message ?? ''))
            sessionId = entityKey(entity)
          }
        }
        const controller = new AbortController()
        active.set(message.requestId, { controller, entity })
        const cfg = (payload?.llm ?? {}) as Record<string, unknown>
        const attachments = sanitizeAttachments(payload?.attachments)
        const clientMessageId = typeof payload?.clientMessageId === 'string' ? payload.clientMessageId : undefined
        await ensureSession(entity)
        lifecycle.noteUserMessage(entity)
        const storedAttachments = await persistIncomingAttachments(entity, attachments)
        if (entity.kind === 'agent') {
          // 已在本次用户回合上下文中的通知由该回合处理，避免结束后重复唤醒。
          pendingNotices.clear()
          emitStatus(entity, 'running')
        }

        const onEvent = (type: string, eventPayload: Record<string, unknown>) => {
          emit(reply(type === 'llm.token' ? 'agent.token' : type, message.requestId, sessionId, eventPayload))
        }
        const askUser = makeAskUser(entity, controller, message.requestId, sessionId)

        try {
          if (entity.kind === 'agent') {
            const result = await core.agent.chat(
              AGENT_SESSION_ID,
              String(payload?.message ?? ''),
              attachments,
              {
                url: String(cfg.url ?? ''),
                apiKey: String(cfg.apiKey ?? ''),
                model: String(cfg.model ?? ''),
                platform: String(cfg.platform ?? ''),
                systemPrompt: String(cfg.systemPrompt ?? ''),
                usageRules: String(cfg.usageRules ?? ''),
                personality: cfg.personality as AgentPersonality | undefined,
              },
              onEvent,
              controller.signal,
              askUser,
              'user',
              undefined,
              { clientMessageId, storedAttachments, entity, wakeSignal: wakeLifetime.signal },
            )
            userCancelledRequests.delete(message.requestId)
            return emit(reply('agent.done', message.requestId, sessionId, { content: result }))
          }

          const { completion } = await core.bots.send(
            entity.id,
            String(payload?.message ?? ''),
            'user',
            {
              entity,
              attachments,
              storedAttachments,
              clientMessageId,
              onEvent,
              signal: controller.signal,
            },
          )
          const result = await completion
          userCancelledRequests.delete(message.requestId)
          return emit(reply('agent.done', message.requestId, sessionId, { content: result.content }))
        } finally {
          active.delete(message.requestId)
          if (entity.kind === 'agent') emitStatus(entity, 'idle')
        }
      }

      if (message.type === 'chat.cancel') {
        if (entity.kind === 'agent') {
          cancelWakes()
          for (const [requestId, target] of active) {
            if (target.entity.kind !== 'agent') continue
            userCancelledRequests.set(requestId, '用户停止了本轮')
            target.controller.abort(new Error('cancelled'))
          }
        }
        const target = active.get(message.requestId)
        if (target) {
          userCancelledRequests.set(message.requestId, '用户停止了本轮')
          // Bot 的中止原因会作为结果文本回显，用可读说明而不是内部标记。
          target.controller.abort(new Error(target.entity.kind === 'bot' ? '用户已取消' : 'cancelled'))
        }
        if (target) {
          for (const [questionId, entry] of answers) {
            if (entry.requestId === message.requestId) {
              entry.reject(new Error('user question cancelled'))
              answers.delete(questionId)
            }
          }
          if (target.entity.kind === 'bot') await core.bots.cancelEntity(target.entity)
          setPendingQuestion(target.entity, null)
          emitStatus(target.entity, 'idle')
          active.delete(message.requestId)
        }
        if (!target && entity.kind === 'bot') await core.bots.cancelEntity(entity)
        return emit(reply('agent.cancelled', message.requestId, sessionId))
      }

      if (message.type === 'user.answer') {
        lifecycle.noteUserMessage(entity)
        const questionId = String(payload?.questionId ?? '')
        const answerValues = (payload?.answers as string[][]) ?? []
        const entry = answers.get(questionId)
        if (entry) {
          answers.delete(questionId)
          entry.resolve(answerValues)
        } else {
          core.bots.answer(questionId, answerValues)
        }
        return emit(reply('user.answer.accepted', message.requestId, sessionId))
      }

      if (message.type === 'question.cancel') {
        const questionId = String(payload?.questionId ?? '')
        const entry = answers.get(questionId)
        if (entry) {
          if (entry.entity.kind === 'agent') cancelWakes()
          userCancelledRequests.set(entry.requestId, '用户取消了提问，本轮已结束')
          answers.delete(questionId)
          entry.cancel()
        } else {
          core.bots.cancelQuestion(questionId)
        }
        return emit(reply('question.cancelled', message.requestId, sessionId))
      }

      if (message.type === 'session.reset') {
        if (entity.kind === 'agent') core.agent.reset(AGENT_SESSION_ID)
        return
      }

      if (message.type === 'agent.compact') {
        if (entity.kind !== 'agent') throw new Error('只有主 Agent 会话支持压缩')
        const cfg = (payload?.llm ?? {}) as Record<string, unknown>
        const content = await core.agent.compact(AGENT_SESSION_ID, {
          url: String(cfg.url ?? ''),
          apiKey: String(cfg.apiKey ?? ''),
          model: String(cfg.model ?? ''),
          platform: String(cfg.platform ?? ''),
          systemPrompt: String(cfg.systemPrompt ?? ''),
          usageRules: String(cfg.usageRules ?? ''),
        })
        return emit(reply('agent.done', message.requestId, sessionId, { content }))
      }

      if (message.type === 'session.stats') {
        if (entity.kind !== 'agent') throw new Error('只有主 Agent 会话支持统计')
        return emit(reply('session.stats', message.requestId, sessionId, core.agent.stats(AGENT_SESSION_ID)))
      }

      if (message.type === 'tools.list') {
        if (entity.kind !== 'agent') return emit(reply('tools.list', message.requestId, sessionId, { tools: [] }))
        return emit(reply('tools.list', message.requestId, sessionId, { tools: core.agent.tools() }))
      }

      return emit(reply('ack', (message as { requestId: string }).requestId, sessionId))
    } catch (error) {
      active.delete(message.requestId)
      // 用户主动停止/取消只代表本轮不继续了（他有别的想法），不是任务失败：
      // 不写错误日志、不回 agent.error，按取消把当前回合正常收口，界面也不显示失败态。
      const cancelNotice = userCancelledRequests.get(message.requestId)
      if (cancelNotice !== undefined) {
        userCancelledRequests.delete(message.requestId)
        if (entity) {
          await appendSessionLog(entity, {
            kind: 'notice',
            level: 'info',
            message: cancelNotice,
          }).catch(() => undefined)
        }
        emit(reply('agent.cancelled', message.requestId, sessionId))
        return
      }
      const value = error as { code?: string }
      const code = value.code ?? 'INTERNAL_ERROR'
      const text = error instanceof Error ? error.message : String(error)
      if (entity) {
        await appendSessionLog(entity, {
          kind: 'error',
          level: 'error',
          message: text,
          data: { code },
        }).catch(() => undefined)
      }
      emit({
        type: 'agent.error',
        requestId: message.requestId,
        sessionId,
        error: { code, message: text },
      })
    } finally {
      if (message.type === 'chat.start') settlingAgentTurns.delete(message.requestId)
    }
  }

  function fireScheduled(task: ScheduledTask): void {
    scheduledQueue.push(task)
    pumpScheduled(0)
  }

  function pumpScheduled(delay: number): void {
    if (disposed || scheduledTimer || !scheduledQueue.length) return
    scheduledTimer = setTimeout(() => {
      scheduledTimer = null
      void runScheduled()
    }, delay)
  }

  async function runScheduled(): Promise<void> {
    if (disposed) return
    // 用户回合进行中：稍后再执行，避免抢占同一 Agent 会话与状态
    if (agentBusy()) {
      pumpScheduled(1500)
      return
    }
    const task = scheduledQueue.shift()
    if (!task) return
    const entity: SessionEntity = { kind: 'agent' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('定时任务处理超时')), INTERNAL_TURN_TIMEOUT_MS)
    const requestId = `schedule-${task.id}`
    settlingAgentTurns.add(requestId)
    active.set(requestId, { controller, entity })
    const sessionId = 'agent'
    try {
      const config = await getConfig()
      if (!config) throw new Error('模型配置不可用')
      await ensureSession(entity)
      emitStatus(entity, 'running')
      const dueAt = Date.parse(task.fireAt)
      const late = Number.isFinite(dueAt) ? Date.now() - dueAt : 0
      const overdue = late > 60_000
        ? `（原定 ${new Date(dueAt).toLocaleString('zh-CN')}，已过期 ${Math.round(late / 60_000)} 分钟）\n`
        : ''
      const instruction = task.target === 'user'
        ? '这是用户设定的定时提醒，请直接、简短地转达给用户，不要调用工具。'
        : '这是用户设定的定时任务。判断是否需要通知用户或继续工作；不需要时回复 NO_ACTION 或空内容。'
      const result = await core.agent.chat(
        AGENT_SESSION_ID,
        `【定时提醒】${overdue}${task.message}\n\n${instruction}`,
        [],
        config,
        () => undefined,
        controller.signal,
        makeAskUser(entity, controller, requestId, sessionId),
        'internal',
        MAX_STEPS_PER_TURN,
        { wakeSignal: wakeLifetime.signal },
      )
      const content = result.trim()
      if (content && !/^NO_ACTION\b/i.test(content)) {
        const turn = core.agent.stats(AGENT_SESSION_ID).turn
        emit({ type: 'schedule.fired', sessionId, payload: { taskId: task.id, content, turn, target: task.target } })
      }
      await markScheduledFired(task.id, content ? '已提醒' : '已处理（无输出）')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const cancelNotice = userCancelledRequests.get(requestId)
      if (cancelNotice !== undefined) {
        // 用户取消只是结束这一轮，不是定时任务失败。
        userCancelledRequests.delete(requestId)
        await markScheduledFired(task.id, cancelNotice).catch(() => undefined)
        return
      }
      await markScheduledFired(task.id, `失败：${message}`).catch(() => undefined)
      if (!disposed && !controller.signal.aborted) {
        emit({ type: 'schedule.error', sessionId, payload: { taskId: task.id }, error: { code: 'SCHEDULE_FAILED', message } })
      }
    } finally {
      clearTimeout(timer)
      active.delete(requestId)
      settlingAgentTurns.delete(requestId)
      userCancelledRequests.delete(requestId)
      emitStatus(entity, 'idle')
      pumpScheduled(0)
    }
  }

  return {
    async withIdleAgent<T>(work: () => Promise<T>): Promise<T> {
      if (agentBusy() || noticeWrites) throw new Error('请先等待主 Agent 完成或停止当前回合')
      const pending = Promise.resolve().then(work)
      agentTransition = pending
      try { return await pending } finally { agentTransition = null }
    },
    notifyAgent,
    fireScheduled,
    send(message: ClientMessage): void {
      if (disposed) return
      void handle(message).catch((error) => {
        emit({
          type: 'agent.error',
          requestId: message.requestId,
          error: { code: 'INTERNAL_ERROR', message: String(error) },
        })
      })
    },
    async cancelEntity(entity: SessionEntity): Promise<void> {
      if (entity.kind === 'agent') cancelWakes()
      const key = entityKey(entity)
      for (const [requestId, target] of active) {
        if (entityKey(target.entity) !== key) continue
        target.controller.abort(new Error('会话已清空'))
        for (const [questionId, entry] of answers) {
          if (entry.requestId === requestId) {
            entry.reject(new Error('会话已清空'))
            answers.delete(questionId)
          }
        }
        active.delete(requestId)
      }
      if (entity.kind === 'bot') await core.bots.cancelEntity(entity)
      setPendingQuestion(entity, null)
      emitStatus(entity, 'idle')
    },
    emitCleared(entity: SessionEntity, sessionId: string): void {
      if (entity.kind === 'agent') core.agent.reset(AGENT_SESSION_ID)
      emit({ type: 'session.cleared', sessionId: entityKey(entity), payload: { entity, sessionId } })
    },
    emitAgentRestored(sessionId: string): void {
      cancelWakes()
      core.agent.reset(AGENT_SESSION_ID)
      emit({ type: 'session.restored', sessionId: 'agent', payload: { entity: { kind: 'agent' }, sessionId } })
    },
    dispose(reason = 'connection closed'): void {
      if (disposed) return
      disposed = true
      cancelWakes()
      if (scheduledTimer) clearTimeout(scheduledTimer)
      scheduledTimer = null
      for (const target of active.values()) target.controller.abort(new Error(reason))
      for (const [questionId, entry] of answers) {
        entry.reject(new Error(reason))
        answers.delete(questionId)
      }
      active.clear()
    },
  }
}
