/**
 * menu 窗口会话状态：按实体隔离视图数据 + 主进程快照。
 *
 * 主进程是会话的唯一写者：这里只缓存会话快照、乐观显示用户消息与流式草稿，
 * 不把消息写回磁盘。切换实体时重新加载快照；清空后主进程会创建新会话目录。
 */

import { computed, reactive } from 'vue'
import type { AgentAttachmentPayload, AgentQuestion, AgentServerMessage, ToolProgressLogData } from '@shared/agent-protocol'
import type { ChatMessage, FileChangePreview, MessageParticipant, QuestionPanel, ToolEvent } from '@shared/chat'
import { decodeStoredMessage } from '@shared/chat'
import type { SessionEntity, SessionLogEntry, SessionStatus, SessionSummary } from '@shared/session'
import { entityKey, parseEntityKey } from '@shared/session'
import type { BotCard } from '@shared/bot-protocol'
import type { BotResultNotice } from '@shared/task-protocol'
import { agentClient, type AgentStreamEvent } from '../../services/agent-client'
import type { ReadyAttachment } from '../../services/attachments'
import { defaultPromptFor } from '@shared/attachments'
import { toPlain } from '@shared/plain'
import { showToast } from '../../services/toast'
import { matchBotMention } from './composer-mention'

function emptyAssistantDraft(turn?: number, participant: MessageParticipant = activeParticipant()): ChatMessage {
  return { text: '', isUser: false, from: participant, to: 'user', attachments: [], fileChanges: [], toolEvents: [], turn, at: Date.now() }
}

function emptyUserMessage(text: string, turn?: number, participant: MessageParticipant = activeParticipant()): ChatMessage {
  return { text, isUser: true, from: 'user', to: participant, attachments: [], fileChanges: [], toolEvents: [], turn, at: Date.now() }
}

function activeParticipant(): MessageParticipant {
  return participantOf(state.activeEntityKey)
}

/** 回合可能在其他实体处于活跃状态时收尾，发言者必须按回合所属实体计算。 */
function participantOf(key: string): MessageParticipant {
  const entity = parseEntityKey(key)
  return entity?.kind === 'bot' ? `bot:${entity.id}` : 'agent'
}

function newClientMessageId(): string {
  return `msg-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
}

interface QuestionItem {
  id: string
  questions: AgentQuestion[]
  entityKey: string
}

interface ConversationState {
  sessionId: string | null
  /** 未发送的输入文本，仅在当前窗口内按实体保留。 */
  composerText: string
  status: SessionStatus
  messages: ChatMessage[]
  draft: ChatMessage | null
  streaming: boolean
  failed: boolean
  question: QuestionItem | null
  questionQueue: QuestionItem[]
  queuedTexts: string[]
  scrollToUserRequest: number
  logs: SessionLogEntry[]
  /** 清空或换到新的主进程会话后，重建该实体的消息视图。 */
  epoch: number
  revision: number
  loadVersion: number
}

interface ChatStoreState extends Omit<ConversationState, 'epoch' | 'revision' | 'loadVersion'> {
  activeEntityKey: string
  bots: BotCard[]
  sessions: SessionSummary[]
}

const conversations = reactive(new Map<string, ConversationState>())
/** 展示态与会话分离，隐藏后丢弃，不从持久记录恢复。 */
const transient = reactive<{ message: ChatMessage | null; entityKey: string; runningKey: string | null; questionKey: string | null; failed: boolean }>({
  message: null, entityKey: 'agent', runningKey: null, questionKey: null, failed: false,
})
const shownResults = new Set<string>()

function conversation(key: string): ConversationState {
  let view = conversations.get(key)
  if (!view) {
    conversations.set(key, {
      sessionId: null, composerText: '', status: 'idle', messages: [], draft: null,
      streaming: false, failed: false, question: null, questionQueue: [],
      queuedTexts: [], scrollToUserRequest: 0, logs: [], epoch: 0,
      revision: 0, loadVersion: 0,
    })
    view = conversations.get(key)!
  }
  return view
}

const activeConversation = computed<ConversationState>(() => conversation(state.activeEntityKey))
const questionConversation = computed(() => {
  const key = transient.questionKey ?? transient.runningKey
  return key ? conversation(key) : activeConversation.value
})

/** 保持输入坞等调用方的当前会话接口，实际数据只存于各实体自己的状态中。 */
const state = reactive<ChatStoreState>({
  activeEntityKey: 'agent',
  bots: [] as BotCard[],
  sessions: [] as SessionSummary[],
  get sessionId() { return activeConversation.value.sessionId },
  set sessionId(value: string | null) { activeConversation.value.sessionId = value },
  get composerText() { return activeConversation.value.composerText },
  set composerText(value: string) { activeConversation.value.composerText = value },
  get status() { return activeConversation.value.status },
  set status(value: SessionStatus) { activeConversation.value.status = value },
  get messages() { return activeConversation.value.messages },
  set messages(value: ChatMessage[]) { activeConversation.value.messages = value },
  get draft() { return activeConversation.value.draft },
  set draft(value: ChatMessage | null) { activeConversation.value.draft = value },
  get streaming() { return activeConversation.value.streaming },
  set streaming(value: boolean) { activeConversation.value.streaming = value },
  get failed() { return activeConversation.value.failed },
  set failed(value: boolean) { activeConversation.value.failed = value },
  get question() { return questionConversation.value.question },
  set question(value: QuestionItem | null) { questionConversation.value.question = value },
  get questionQueue() { return questionConversation.value.questionQueue },
  set questionQueue(value: QuestionItem[]) { questionConversation.value.questionQueue = value },
  get queuedTexts() { return activeConversation.value.queuedTexts },
  set queuedTexts(value: string[]) { activeConversation.value.queuedTexts = value },
  get scrollToUserRequest() { return activeConversation.value.scrollToUserRequest },
  set scrollToUserRequest(value: number) { activeConversation.value.scrollToUserRequest = value },
  get logs() { return activeConversation.value.logs },
  set logs(value: SessionLogEntry[]) { activeConversation.value.logs = value },
})

const activeEntity = computed<SessionEntity>(
  () => parseEntityKey(state.activeEntityKey) ?? { kind: 'agent' },
)

const displayMessages = computed<ChatMessage[]>(() =>
  state.draft ? [...state.messages, state.draft] : [...state.messages],
)

function isActive(entityKeyValue: string): boolean {
  return state.activeEntityKey === entityKeyValue
}

function mergeMessage(message: ChatMessage, view = activeConversation.value): void {
  if (message.id) {
    const index = view.messages.findIndex((item) => item.id === message.id)
    if (index >= 0) {
      view.messages[index] = { ...view.messages[index], ...message }
      return
    }
  }
  view.messages.push(message)
}

function upsertSessionSummary(summary: SessionSummary): void {
  const key = entityKey(summary.entity)
  const index = state.sessions.findIndex((item) => entityKey(item.entity) === key)
  if (index >= 0) state.sessions[index] = summary
  else state.sessions.push(summary)
}

async function refreshContacts(): Promise<void> {
  const [bots, sessions] = await Promise.all([
    window.parallax.bots.list().catch(() => []),
    window.parallax.session.list().catch(() => []),
  ])
  state.bots = bots
  state.sessions = sessions
}

async function refreshActive(): Promise<void> {
  await refreshConversation(state.activeEntityKey)
}

async function refreshConversation(key: string): Promise<void> {
  const view = conversation(key)
  const version = ++view.loadVersion
  const revision = view.revision
  const [snapshot, logs] = await Promise.all([
    window.parallax.session.current(key),
    window.parallax.session.logs(key, 80).catch(() => []),
  ])
  if (version !== view.loadVersion) return
  if (view.streaming) return
  // 快照读取期间有后台事件到达时重新读取，避免旧快照覆盖新消息或清空事件。
  if (revision !== view.revision) return refreshConversation(key)
  const changedSession = view.sessionId !== null && view.sessionId !== snapshot.sessionId
  const locals = changedSession ? [] : view.messages.filter(message => message.local)
  if (changedSession) {
    view.scrollToUserRequest = 0
    view.epoch++
    view.composerText = ''
    view.queuedTexts = []
  }
  view.sessionId = snapshot.sessionId
  view.status = snapshot.status
  const messages = snapshot.messages.map(decodeStoredMessage)
  for (const local of locals) {
    const anchor = local.localAfterId ? messages.findIndex(message => message.id === local.localAfterId) : -1
    if (anchor < 0) { messages.push(local); continue }
    let end = anchor + 1
    while (end < messages.length && !messages[end].isUser) end++
    messages.splice(end, 0, local)
  }
  view.messages = messages
  view.logs = logs
  view.draft = null
  view.streaming = false
  for (const entry of logs) applyProgressLog(view, entry, key)
  view.failed = false
  view.question = null
  view.questionQueue = []
  if (snapshot.pendingQuestion) {
    offerQuestion(snapshot.pendingQuestion.questionId, snapshot.pendingQuestion.questions, key)
  }
}

let switchVersion = 0

async function switchEntity(entity: SessionEntity): Promise<void> {
  if (entity.kind === 'bot' && !entity.taskId && !entity.executionId) {
    const id = entity.id
    if (state.bots.some(bot => bot.id === id && bot.interactionType === 'conversation')) {
      entity = { kind: 'bot', id, conversation: true }
    }
  }
  const version = ++switchVersion
  const key = entityKey(entity)
  if (key === state.activeEntityKey) return
  try {
    // 目标会话仍由后台回合实时维护时无需重读，切回即可原样恢复。
    if (!conversation(key).streaming) await refreshConversation(key)
    if (version !== switchVersion) return
    state.activeEntityKey = key
  } catch (error) {
    if (version === switchVersion) showToast(`切换会话失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function initialize(): Promise<void> {
  await refreshContacts()
  await refreshActive()
  if (subscribed) return
  subscribed = true
  agentClient.onServerEvent((event) => handleServerEvent(event))
}

let subscribed = false

/** 日志正文保存过程快照，直聊、后台委托与重载恢复共用同一入口。 */
function applyProgressLog(view: ConversationState, entry: SessionLogEntry, key: string): void {
  const data = entry.data as Partial<ToolProgressLogData> | undefined
  const progress = data?.toolProgress
  if (!progress || typeof progress.id !== 'string' || typeof progress.name !== 'string') return
  if (view.sessionId && view.sessionId !== progress.sessionId) return
  const messages = view.draft ? [...view.messages, view.draft] : view.messages
  const found = messages.flatMap(message => message.toolEvents).find(event => event.id === progress.id)
  if (found) {
    // 正式消息已带完整过程时，不用旧日志覆盖收尾结果。
    if (found.running || !found.progress) found.progress = entry.message
    return
  }
  if (view.status === 'idle' && !view.streaming) return
  const currentTurn = Math.max(0, ...view.messages.filter(message => message.isUser).map(message => message.turn ?? 0))
  if (currentTurn && progress.turn !== currentTurn) return
  if (!view.draft) view.draft = emptyAssistantDraft(progress.turn, participantOf(key))
  view.draft.toolEvents.push({ id: progress.id, name: progress.name, running: true, error: false, progress: entry.message })
}

function acceptLog(view: ConversationState, entry: SessionLogEntry, key: string): void {
  const progress = (entry.data as Partial<ToolProgressLogData> | undefined)?.toolProgress
  if (progress && view.sessionId && progress.sessionId !== view.sessionId) return
  if (view.logs.some(item => item.seq === entry.seq)) return
  view.logs = [...view.logs, entry].slice(-200)
  applyProgressLog(view, entry, key)
}

function handleServerEvent(event: AgentServerMessage): void {
  const payload = event.payload ?? {}
  if (event.type === 'bot.result') {
    const result = payload.result as BotResultNotice | undefined
    if (!result || shownResults.has(result.executionId)) return
    shownResults.add(result.executionId)
    transient.entityKey = `run:${result.botId}:${result.executionId}`
    if (transient.questionKey === transient.entityKey) transient.questionKey = null
    if (transient.runningKey !== transient.entityKey) conversations.delete(transient.entityKey)
    transient.failed = result.status === 'failed'
    transient.message = {
      id: result.executionId, text: result.content, isUser: false, from: `bot:${result.botId}`, to: 'user',
      attachments: [], fileChanges: [], toolEvents: [], at: Date.now(),
    }
    return
  }
  if (event.type === 'task.changed' && payload.deleted && event.sessionId) {
    conversations.delete(event.sessionId)
    if (state.activeEntityKey === event.sessionId) void switchEntity({ kind: 'agent' })
    return
  }
  const key = String(event.sessionId ?? '')
  const view = conversations.get(key)
  if (view && event.type.startsWith('session.')) view.revision++
  if (event.type === 'session.changed') {
    const status = payload.status as SessionStatus | undefined
    const summary = state.sessions.find((item) => entityKey(item.entity) === key)
    if (summary && status) summary.status = status
    if (view && status) {
      view.status = status
      if (status !== 'waiting_user' && view.question) {
        view.question = view.questionQueue.shift() ?? null
      }
      if (status === 'idle' && !view.streaming && view.draft) {
        view.draft = null
        void refreshConversation(key)
      }
      if (isActive(key) && status === 'idle' && !view.streaming) void drainQueued()
    }
    return
  }
  if (event.type === 'session.message') {
    const message = payload.message as Parameters<typeof decodeStoredMessage>[0] | undefined
    if (message) {
      const summary = state.sessions.find((item) => entityKey(item.entity) === key)
      if (summary && message.content.trim()) {
        summary.lastMessagePreview = message.content.length > 120
          ? `${message.content.slice(0, 120)}…`
          : message.content
        summary.lastMessageAt = message.at ?? Date.now()
      }
      if (view) {
        // 直聊 Bot 收尾广播整轮记录，本窗口结束后统一用快照替换流式草稿。
        if (view.streaming && message.role === 'assistant' && !message.internalEvent) return
        mergeMessage(decodeStoredMessage(message), view)
        if (!view.streaming && view.draft) {
          const ids = new Set(message.toolEvents?.map(item => item.id))
          view.draft.toolEvents = view.draft.toolEvents.filter(item => !ids.has(item.id))
          if (!view.draft.toolEvents.length && !view.draft.text) view.draft = null
        }
      }
    }
    return
  }
  if (event.type === 'session.log') {
    const entry = payload.entry as SessionLogEntry | undefined
    if (view && entry) acceptLog(view, entry, key)
    return
  }
  if (event.type === 'session.question') {
    const entity = parseEntityKey(key)
    if (entity?.kind === 'bot' && entity.executionId) transient.questionKey = key
    if (!view && !transient.questionKey) return
    const questionId = String(payload.questionId ?? '')
    const questions = payload.questions as AgentQuestion[] | undefined
    if (questionId && Array.isArray(questions)) offerQuestion(questionId, questions, key)
    return
  }
  if (event.type === 'session.cleared' || event.type === 'session.restored') {
    if (view) {
      resetConversation(view, typeof payload.sessionId === 'string' ? payload.sessionId : null)
      if (event.type === 'session.restored') void refreshConversation(key)
    }
    return
  }
  if (event.type === 'schedule.fired') {
    if (!isActive('agent')) return
    const content = String(payload.content ?? '')
    if (!content.trim()) return
    void refreshActive()
    return
  }
  if (event.type === 'schedule.error') {
    void addLocalMessage(`定时任务处理失败：${event.error?.message ?? '未知错误'}`)
  }
  if (event.type === 'agent.error' && isActive(key)) {
    void addLocalMessage(`Agent 执行失败：${event.error?.message ?? '未知错误'}`)
  }
}

function handleStreamEvent(event: AgentServerMessage, view: ConversationState): void {
  const payload = event.payload ?? {}
  if (event.type.startsWith('session.')) view.revision++
  if (event.type === 'session.message') {
    const message = payload.message as Parameters<typeof decodeStoredMessage>[0] | undefined
    if (message) {
      const key = String(event.sessionId ?? '')
      const summary = state.sessions.find((item) => entityKey(item.entity) === key)
      if (summary && message.content.trim()) {
        summary.lastMessagePreview = message.content.length > 120
          ? `${message.content.slice(0, 120)}…`
          : message.content
        summary.lastMessageAt = message.at ?? Date.now()
      }
      mergeMessage(decodeStoredMessage(message), view)
    }
  } else if (event.type === 'session.log') {
    const entry = payload.entry as SessionLogEntry | undefined
    if (entry) acceptLog(view, entry, String(event.sessionId ?? ''))
  } else if (event.type === 'session.changed') {
    const status = payload.status as SessionStatus | undefined
    if (status) view.status = status
  }
}

function offerQuestion(id: string, questions: AgentQuestion[], entityKeyValue: string): void {
  const view = conversation(entityKeyValue)
  if (view.question?.id === id || view.questionQueue.some((item) => item.id === id)) return
  const item: QuestionItem = { id, questions, entityKey: entityKeyValue }
  if (view.question) view.questionQueue.push(item)
  else view.question = item
}

function mergeFileChanges(draft: ChatMessage, changes: unknown): void {
  if (!Array.isArray(changes)) return
  for (const change of changes as FileChangePreview[]) {
    if (
      change &&
      typeof change === 'object' &&
      !draft.fileChanges.some((item) => item.path === change.path && item.operation === change.operation)
    ) {
      draft.fileChanges.push(change)
    }
  }
}

function applyToolEvent(
  view: ConversationState,
  event: Extract<AgentStreamEvent, { type: 'tool' }>,
  participant: MessageParticipant,
): void {
  if (!view.draft) view.draft = emptyAssistantDraft(undefined, participant)
  const draft = view.draft
  const existing = draft.toolEvents.find((item) => item.id === event.id)
  if (!existing) {
    const created: ToolEvent = {
      id: event.id,
      name: event.name,
      running: event.running,
      error: event.error,
    }
    if (event.details !== undefined) {
      if (event.error) created.errorMessage = String(event.details ?? '')
      else created.parameters = event.details
    }
    if (event.changes) created.changes = event.changes as ToolEvent['changes']
    draft.toolEvents.push(created)
    mergeFileChanges(draft, event.changes)
    return
  }
  existing.running = event.running
  existing.error = event.error
  if (event.details !== undefined) {
    if (event.error) existing.errorMessage = String(event.details ?? '')
    else if (event.running) existing.parameters = event.details
    else existing.result = event.details
  }
  if (event.changes) existing.changes = event.changes as ToolEvent['changes']
  mergeFileChanges(draft, event.changes)
}

function finishDraft(view: ConversationState, finalText: string): void {
  const draft = view.draft
  if (!draft) return
  draft.text = finalText
  view.draft = null
  if (!draft.text.trim() && !draft.toolEvents.length) return
  view.messages.push(draft)
}

function stopTurnToolAnimations(view: ConversationState): void {
  for (const message of view.messages) {
    for (const event of message.toolEvents) event.running = false
  }
  if (view.draft) {
    for (const event of view.draft.toolEvents) event.running = false
  }
}

async function enqueueText(value: string): Promise<void> {
  state.messages.push({
    text: `->next task: ${value}`,
    isUser: true,
    from: 'user',
    to: activeParticipant(),
    attachments: [],
    fileChanges: [],
    toolEvents: [],
    queued: true,
  })
  state.queuedTexts.push(value)
  state.scrollToUserRequest += 1
}

async function send(text: string, attachments: ReadyAttachment[] = []): Promise<void> {
  const value = text.trim()
  if (!value && !attachments.length) return
  // 与输入框引用高亮共用同一份解析规则。
  const mention = matchBotMention(value, state.bots)
  if (isBusy()) {
    if (transient.runningKey || transient.questionKey || mention || /^@\S+\s/.test(value)) {
      showToast('请等待当前回复完成，或先停止执行')
      return
    }
    if (!attachments.length) await enqueueText(value)
    return
  }
  transient.message = null
  const mentionedBot = mention?.bot
  const selected = activeEntity.value
  const bot = mentionedBot || (selected.kind === 'bot' && !selected.conversation && !selected.taskId && !selected.executionId
    ? state.bots.find(bot => bot.id === selected.id) : undefined)
  if (bot) {
    const prompt = (mention ? value.slice(mention.prefix.length).trim() : value)
      || (attachments.length ? defaultPromptFor(attachments.map(item => item.meta.mimeType)) : '')
    if (!prompt && !attachments.length) return
    try {
      const entity = await window.parallax.bots.prepare(bot.id, prompt)
      if (entity.kind !== 'bot') return
      if (entity.executionId) {
        transient.runningKey = entityKey(entity)
        try { await runTurn(transient.runningKey, prompt, false, attachments) }
        finally { transient.runningKey = null; conversations.delete(entityKey(entity)) }
      } else {
        await switchEntity(entity)
        await runTurn(entityKey(entity), prompt, false, attachments)
      }
    } catch (error) {
      showToast(`启动 Bot 失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
    return
  }
  await runTurn(state.activeEntityKey, value, false, attachments)
}

function isBusy(): boolean {
  return Boolean(transient.runningKey || transient.questionKey) || state.streaming || state.status !== 'idle'
}

async function drainQueued(): Promise<void> {
  const key = state.activeEntityKey
  if (isBusy() || !state.queuedTexts.length) return
  const next = state.queuedTexts.shift()!
  await runTurn(key, next, true)
}

async function runTurn(
  entityKeyValue: string,
  value: string,
  reuseQueued: boolean,
  attachments: ReadyAttachment[] = [],
): Promise<void> {
  // 回合按实体隔离：切换会话后这里继续写入原实体视图，不依赖当前活跃身份。
  const view = conversation(entityKeyValue)
  const participant = participantOf(entityKeyValue)
  view.failed = false
  const metas: ChatMessage['attachments'] = []
  const payloads: AgentAttachmentPayload[] = []
  if (attachments.length) {
    const persisted = await window.parallax.attachments
      .persist(
        entityKeyValue,
        toPlain(attachments.map((item) => ({
          id: item.meta.id,
          fileName: item.meta.fileName,
          mimeType: item.meta.mimeType,
          localPath: item.meta.localPath,
          dataBase64: item.payload.data,
        }))),
      )
      .catch(() => [])
    const paths = new Map(persisted.map((item) => [item.id, item.localPath]))
    for (const item of attachments) {
      const localPath = paths.get(item.meta.id) ?? ''
      if (!localPath) {
        await addLocalMessage(`附件「${item.meta.fileName}」文件已失效，请重新粘贴`, view)
        continue
      }
      metas.push({ ...item.meta, localPath })
      payloads.push(item.payload)
    }
    if (!value && !metas.length) return
  }

  let currentUserMessage: ChatMessage | null = null
  view.revision++
  if (reuseQueued) {
    const target = view.messages.find((message) => message.queued && message.text === `->next task: ${value}`)
    if (target) {
      target.text = value
      target.queued = false
      target.id = newClientMessageId()
      currentUserMessage = target
      if (metas.length) target.attachments.push(...metas)
    }
  }
  if (!currentUserMessage) {
    currentUserMessage = emptyUserMessage(value, undefined, participant)
    currentUserMessage.id = newClientMessageId()
    if (metas.length) currentUserMessage.attachments = metas
    view.messages.push(currentUserMessage)
  }
  if (!reuseQueued) view.scrollToUserRequest += 1
  view.draft = emptyAssistantDraft(undefined, participant)
  view.streaming = true

  let cancelledByUser = false
  try {
    for await (const event of agentClient.chatStream(entityKeyValue, value, {
      clientMessageId: currentUserMessage.id,
      attachments: payloads,
      onEvent: (event) => handleStreamEvent(event, view),
    })) {
      if (event.type === 'token') {
        if (!event.text) continue
        if (!view.draft) view.draft = emptyAssistantDraft(undefined, participant)
        // 步数上限提示可能没有独立的轮次事件。
        if (view.draft.toolEvents.length) {
          finishDraft(view, view.draft.text)
          view.draft = emptyAssistantDraft(undefined, participant)
        }
        view.draft.text += event.text
      } else if (event.type === 'round') {
        if (view.draft?.toolEvents.length || view.draft?.text) {
          finishDraft(view, view.draft.text)
          view.draft = emptyAssistantDraft(undefined, participant)
        }
      } else if (event.type === 'tool') {
        applyToolEvent(view, event, participant)
      } else if (event.type === 'question') {
        offerQuestion(event.questionId, event.questions, entityKeyValue)
      } else if (event.type === 'cancelled') {
        cancelledByUser = true
      }
    }
    finishDraft(view, view.draft?.text ?? '')
    if (cancelledByUser) {
      // 用户主动取消是本轮的正常收尾，用中性提示展示，不标红也不当成失败。
      view.messages.push({
        text: '用户已取消',
        isUser: false,
        attachments: [],
        fileChanges: [],
        toolEvents: [],
        local: true,
        cancelled: true,
        localAfterId: currentUserMessage.id,
        at: Date.now(),
      })
    }
  } catch (error) {
    view.failed = true
    if (!view.draft) view.draft = emptyAssistantDraft(undefined, participant)
    view.draft.text = error instanceof Error ? error.message : String(error)
    finishDraft(view, view.draft.text)
  } finally {
    stopTurnToolAnimations(view)
    view.streaming = false
    view.questionQueue = view.questionQueue.filter((item) => item.entityKey !== entityKeyValue)
    if (view.question?.entityKey === entityKeyValue) view.question = view.questionQueue.shift() ?? null
    // 会话仍活跃时补读快照；后台收尾只维护自身视图，切回时由 switchEntity 刷新。
    if (isActive(entityKeyValue)) await refreshConversation(entityKeyValue)
  }
  if (view.queuedTexts.length) {
    const next = view.queuedTexts.shift()!
    await runTurn(entityKeyValue, next, true)
  }
}

function findAskToolEvent(): ToolEvent | null {
  const view = questionConversation.value
  if (view.draft) {
    const found = view.draft.toolEvents.find((item) => item.name === 'ask_user_question')
    if (found) return found
  }
  for (let index = view.messages.length - 1; index >= 0; index--) {
    const found = view.messages[index].toolEvents.find((item) => item.name === 'ask_user_question')
    if (found) return found
  }
  return null
}

function answer(answers: string[][]): void {
  const question = state.question
  if (!question) return
  questionConversation.value.revision++
  const trace: QuestionPanel = {
    questions: question.questions.map((item) => ({
      question: item.question,
      header: item.header,
      type: item.type ?? 'choice',
      options: item.options ?? [],
      multiSelect: Boolean(item.multiSelect),
    })),
    answers,
    skipped: answers.every((item) => !item.length),
  }
  const target = findAskToolEvent()
  if (target) target.questionPanels = [...(target.questionPanels ?? []), trace]
  agentClient.answerQuestion(question.entityKey, question.id, answers)
  state.question = state.questionQueue.shift() ?? null
}

async function addLocalMessage(text: string, view = activeConversation.value): Promise<void> {
  view.messages.push({
    text,
    isUser: false,
    attachments: [],
    fileChanges: [],
    toolEvents: [],
    local: true,
  })
}

/** 仅用于界面提示的本地系统消息，不写入会话或模型上下文。 */
async function addLocalNotice(text: string, view = activeConversation.value): Promise<void> {
  view.messages.push({
    text,
    isUser: false,
    from: 'system',
    to: 'user',
    attachments: [],
    fileChanges: [],
    toolEvents: [],
    internalEvent: true,
    local: true,
  })
}

async function clearContext(): Promise<void> {
  cancel()
  const entityKeyValue = state.activeEntityKey
  const sessionId = await window.parallax.session.clear(entityKeyValue)
  const view = conversation(entityKeyValue)
  if (view.sessionId !== sessionId) resetConversation(view, sessionId)
  await refreshContacts()
}

function resetConversation(view: ConversationState, sessionId: string | null): void {
  view.revision++
  view.loadVersion++
  view.scrollToUserRequest = 0
  view.epoch++
  view.sessionId = sessionId
  view.composerText = ''
  view.messages = []
  view.draft = null
  view.streaming = false
  view.failed = false
  view.question = null
  view.questionQueue = []
  view.queuedTexts = []
  view.logs = []
  view.status = 'idle'
}

/** /retry：只对主 Agent；清空当前会话后重发最后一条用户消息。 */
async function retryLast(): Promise<void> {
  if (state.streaming || state.activeEntityKey !== 'agent') return
  let index = -1
  for (let cursor = state.messages.length - 1; cursor >= 0; cursor -= 1) {
    if (state.messages[cursor].isUser && !state.messages[cursor].local) {
      index = cursor
      break
    }
  }
  if (index < 0) return
  const source = state.messages[index]
  const text = source.text
  const ready: ReadyAttachment[] = []
  for (const meta of source.attachments) {
    const content = await window.parallax.attachments.readContent('agent', meta.localPath)
    if (!content) {
      await addLocalMessage(`附件「${meta.fileName}」文件已失效，请重新粘贴`)
      continue
    }
    ready.push({
      meta,
      payload: {
        id: meta.id,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        data: content.dataBase64,
        width: meta.width,
        height: meta.height,
      },
    })
  }
  await clearContext()
  const prompt = text || defaultPromptFor(ready.map((item) => item.meta.mimeType))
  await send(prompt, ready)
}

function cancel(): void {
  agentClient.cancelCurrent(transient.questionKey ?? transient.runningKey ?? state.activeEntityKey)
}

function cancelQuestion(): void {
  const question = state.question
  if (!question) return
  questionConversation.value.revision++
  state.question = state.questionQueue.shift() ?? null
  agentClient.cancelQuestion(question.entityKey, question.id)
}

export const chat = {
  transient,
  state,
  conversation,
  get activeEntity(): SessionEntity {
    return activeEntity.value
  },
  get displayMessages(): ChatMessage[] {
    return displayMessages.value
  },
  get busy(): boolean {
    return isBusy()
  },
  initialize,
  refreshContacts,
  switchEntity,
  send,
  clearContext,
  answer,
  cancel,
  cancelQuestion,
  addLocalMessage,
  addLocalNotice,
  retryLast,
}
