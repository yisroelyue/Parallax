import { mkdir, readdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BotTaskRecord, BotTaskSummary } from '../../shared/task-protocol'
import type { BotDefinition } from '../../shared/bot-protocol'
import { readJson, writeJson } from './json-store'
import {
  PARALLAX_PATHS,
  sessionAttachmentsDir,
  sessionConversationFile,
  sessionDir,
  sessionEntityDir,
  sessionFilesDir,
  sessionMetaFile,
  sessionScreenshotsDir,
  sessionTmpDir,
} from './paths'
import {
  entityKey,
  parseEntityKey,
  type EntitySessionSnapshot,
  type SessionEntity,
  type SessionStatus,
  type SessionSummary,
  type AgentSessionHistoryItem,
} from '../../shared/session'
import type { AgentQuestion } from '../../shared/agent-protocol'
import type { StoredConversation, StoredMessage } from '../../shared/chat'

/**
 * 会话存储唯一入口。
 *
 * 主会话、持久任务、一次性诊断统一在 sessions 下分类；一个会话一个时间戳目录。
 * Task 的当前指针写入 task.json，主 Agent 指针只存内存；清空会更新指针并保留旧目录。
 * 没有 state.json / generation：会话 id 本身就是写入守卫，换 id 后旧写入自然失效。
 */

export interface SessionMeta {
  version: number
  id: string
  entity: SessionEntity
  startedAt: string
  endedAt?: string
  endReason?: 'manual' | 'idle' | 'switch'
}

interface Preview {
  text: string
  at: number
}

const active = new Map<string, string>()
const statuses = new Map<string, SessionStatus>()
const previews = new Map<string, Preview>()
const pendingQuestions = new Map<string, { questionId: string; questions: AgentQuestion[] }>()
const locks = new Map<string, Promise<unknown>>()
const tasks = new Map<string, BotTaskRecord>()
let tasksLoaded = false
const taskListeners = new Set<(entity: SessionEntity, deleted: boolean) => void>()

/** 持久任务落盘后统一通知，覆盖直聊、委托与定时创建入口。 */
export function onBotTasksChanged(listener: (entity: SessionEntity, deleted: boolean) => void): () => void {
  taskListeners.add(listener)
  return () => { taskListeners.delete(listener) }
}

interface TaskFile {
  version: 1
  task: BotTaskRecord
  sessionId: string
}

/** 任务索引与会话指针一起持久化；执行状态与进程连接不恢复。 */
export async function listBotTasks(): Promise<BotTaskSummary[]> {
  return enqueue('task-catalog', async () => {
    if (tasksLoaded) return taskSummaries()
    await mkdir(PARALLAX_PATHS.conversationsDir, { recursive: true })
    for (const entry of await readdir(PARALLAX_PATHS.conversationsDir, { withFileTypes: true })) {
      const key = 'conversation:' + entry.name
      if (!entry.isDirectory() || !parseEntityKey(key) || active.has(key)) continue
      const pointer = await readJson<{ sessionId: string }>(join(PARALLAX_PATHS.conversationsDir, entry.name, 'current.json'))
      if (pointer && /^\d{8}-\d{6}-\d{3}(?:-\d+)?$/.test(pointer.sessionId)) active.set(key, pointer.sessionId)
    }
    let entries
    try { entries = await readdir(PARALLAX_PATHS.tasksDir, { withFileTypes: true }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { tasksLoaded = true; return taskSummaries() }
      throw error
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue
      const stored = await readJson<TaskFile>(join(PARALLAX_PATHS.tasksDir, entry.name, 'task.json'))
      if (!stored || stored.version !== 1 || stored.task?.id !== entry.name
        || !parseEntityKey(`task:${stored.task.botId}:${stored.task.id}`)
        || !/^\d{8}-\d{6}-\d{3}(?:-\d+)?$/.test(stored.sessionId)) continue
      if (stored.task.botId === 'news') continue // 旧资讯任务保留在磁盘，订阅由资讯独立管理。
      const entity: SessionEntity = { kind: 'bot', id: stored.task.botId, taskId: stored.task.id }
      tasks.set(stored.task.id, stored.task)
      if (!active.has(entityKey(entity))) active.set(entityKey(entity), stored.sessionId)
    }
    tasksLoaded = true
    return taskSummaries()
  })
}

/** 冷启动只读盘一次；后续由主进程创建、删除和状态事件维护索引。 */
function taskSummaries(): BotTaskSummary[] {
  // 新建任务在会话落盘完成前没有活动指针，不提前暴露给列表。
  return [...tasks.values()].filter(task => active.has(entityKey({ kind: 'bot', id: task.botId, taskId: task.id }))).map(task => ({
    ...task, status: getSessionStatus({ kind: 'bot', id: task.botId, taskId: task.id }),
  })).sort((a, b) => b.createdAt - a.createdAt)
}

export async function botTaskEntity(taskId: string, botId?: string): Promise<SessionEntity> {
  await listBotTasks()
  const task = tasks.get(taskId)
  if (!task || (botId && task.botId !== botId)) throw new Error('任务不存在或不属于此 Bot')
  return { kind: 'bot', id: task.botId, taskId }
}

/** 一次性执行与持久任务使用各自目录，共用会话原文、附件及诊断存储。 */
export async function createBotExecution(bot: BotDefinition, title: string): Promise<SessionEntity> {
  await listBotTasks()
  if (bot.interactionType === 'conversation') {
    const entity: SessionEntity = { kind: 'bot', id: bot.id, conversation: true }
    await ensureSession(entity)
    return entity
  }
  const id = randomUUID()
  const entity: SessionEntity = { kind: 'bot', id: bot.id, ...(bot.interactionType === 'task' ? { taskId: id } : { executionId: id }) }
  const task: BotTaskRecord = { id, botId: bot.id, title: title.trim().slice(0, 120) || bot.name, createdAt: Date.now() }
  if (bot.interactionType === 'task') tasks.set(id, task)
  try {
    await ensureSession(entity)
    if (bot.interactionType === 'task') {
      for (const listener of taskListeners) listener(entity, false)
    }
    return entity
  } catch (error) {
    tasks.delete(id)
    throw error
  }
}

/** 调用方先取消并等待在途执行，再删除；与会话写入使用同一把锁。 */
export function deleteBotTask(entity: SessionEntity): Promise<void> {
  if (entity.kind !== 'bot' || (!entity.taskId && !entity.conversation)) throw new Error('只能删除持久任务或会话')
  return enqueue('task-catalog', () => enqueue(entityKey(entity), async () => {
    active.delete(entityKey(entity))
    if (entity.taskId) tasks.delete(entity.taskId)
    statuses.delete(entityKey(entity))
    previews.delete(entityKey(entity))
    pendingQuestions.delete(entityKey(entity))
    await rm(sessionEntityDir(entity), { recursive: true, force: true })
    if (entity.taskId) for (const listener of taskListeners) listener(entity, true)
  }))
}

/** 删除 Bot 前核对其所有任务与执行，而非只看 Bot 模板入口。 */
export function botConversations(): SessionEntity[] {
  return [...active.keys()].map(parseEntityKey).filter((e): e is SessionEntity => e?.kind === 'bot' && !!e.conversation)
}

export function botExecutionEntities(botId: string): SessionEntity[] {
  return [...active.keys()].map(parseEntityKey)
    .filter((entity): entity is SessionEntity => entity?.kind === 'bot' && entity.id === botId)
}

function enqueue<T>(key: string, job: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.then(job, job)
  locks.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/** 本地时间戳：YYYYMMDD-HHmmss-SSS。 */
export function sessionStamp(now = new Date()): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
}

/** 当前会话 id；没有会话返回 null。 */
export function activeSessionId(entity: SessionEntity): string | null {
  return active.get(entityKey(entity)) ?? null
}

export function getSessionStatus(entity: SessionEntity): SessionStatus {
  return statuses.get(entityKey(entity)) ?? 'idle'
}

export function setSessionStatus(entity: SessionEntity, status: SessionStatus): void {
  statuses.set(entityKey(entity), status)
}

export function setPendingQuestion(
  entity: SessionEntity,
  question: { questionId: string; questions: AgentQuestion[] } | null,
): void {
  const key = entityKey(entity)
  if (question) pendingQuestions.set(key, question)
  else pendingQuestions.delete(key)
}

export function getPendingQuestion(
  entity: SessionEntity,
): { questionId: string; questions: AgentQuestion[] } | undefined {
  return pendingQuestions.get(entityKey(entity))
}

export function noteSessionPreview(entity: SessionEntity, message: StoredMessage): void {
  const text = message.content.trim()
  if (!text) return
  previews.set(entityKey(entity), {
    text: text.length > 120 ? `${text.slice(0, 120)}…` : text,
    at: typeof message.at === 'number' ? message.at : Date.now(),
  })
}

export function sessionSummary(entity: SessionEntity): SessionSummary {
  const preview = previews.get(entityKey(entity))
  return {
    entity,
    status: getSessionStatus(entity),
    sessionId: activeSessionId(entity),
    ...(preview ? { lastMessagePreview: preview.text, lastMessageAt: preview.at } : {}),
  }
}

async function markEnded(entity: SessionEntity, sessionId: string, reason: 'manual' | 'idle' | 'switch'): Promise<void> {
  const file = sessionMetaFile(entity, sessionId)
  const meta = await readJson<SessionMeta>(file)
  if (!meta) return
  await writeJson(file, {
    ...meta,
    endedAt: new Date().toISOString(),
    endReason: reason,
  } satisfies SessionMeta)
}

async function createSessionLocked(
  entity: SessionEntity,
  reason?: 'manual' | 'idle',
): Promise<string> {
  const key = entityKey(entity)
  if (entity.kind === 'bot' && entity.taskId && !tasks.has(entity.taskId)) throw new Error('任务不存在')
  const previous = active.get(key)
  if (previous) await markEnded(entity, previous, reason ?? 'idle')

  const root = sessionEntityDir(entity)
  await mkdir(root, { recursive: true })
  let id = sessionStamp()
  for (let index = 2; ; index += 1) {
    try {
      await mkdir(sessionDir(entity, id), { recursive: false })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      id = `${sessionStamp()}-${index}`
    }
  }
  await Promise.all([
    mkdir(sessionAttachmentsDir(entity, id), { recursive: true }),
    mkdir(sessionFilesDir(entity, id), { recursive: true }),
    mkdir(sessionScreenshotsDir(entity, id), { recursive: true }),
    mkdir(sessionTmpDir(entity, id), { recursive: true }),
  ])
  const meta: SessionMeta = {
    version: 1,
    id,
    entity,
    startedAt: new Date().toISOString(),
  }
  await writeJson(sessionMetaFile(entity, id), meta)
  await writeJson(sessionConversationFile(entity, id), {
    version: 1,
    sessionId: id,
    messages: [],
  } satisfies StoredConversation)
  if (entity.kind === 'bot' && entity.taskId) {
    const task = tasks.get(entity.taskId)
    if (!task) throw new Error('任务不存在')
    await writeJson(join(root, 'task.json'), { version: 1, task, sessionId: id } satisfies TaskFile)
  }
  if (entity.kind === 'bot' && entity.conversation) {
    await writeJson(join(root, 'current.json'), { sessionId: id })
  }
  active.set(key, id)
  statuses.set(key, 'idle')
  previews.delete(key)
  pendingQuestions.delete(key)
  return id
}

/** 确保当前实体有活动会话；没有就新建。 */
export function ensureSession(entity: SessionEntity): Promise<string> {
  const key = entityKey(entity)
  const current = active.get(key)
  if (current) return Promise.resolve(current)
  return enqueue(key, async () => {
    const again = active.get(key)
    if (again) return again
    return createSessionLocked(entity)
  })
}

/** 清空当前会话：给旧目录写结束标记，立即新建一个时间戳目录作为当前会话。 */
export function clearSession(entity: SessionEntity, reason: 'manual' | 'idle'): Promise<string> {
  return enqueue(entityKey(entity), async () => {
    return createSessionLocked(entity, reason)
  })
}

/** 读取当前会话原文；没有会话或文件属于旧会话时返回 []。 */
export async function loadSessionMessages(entity: SessionEntity): Promise<StoredMessage[]> {
  const key = entityKey(entity)
  const sessionId = active.get(key)
  if (!sessionId) return []
  const stored = await readJson<StoredConversation>(sessionConversationFile(entity, sessionId))
  if (!stored || stored.sessionId !== sessionId || !Array.isArray(stored.messages)) return []
  return stored.messages.filter((item) => item && typeof item.content === 'string')
}

function mergeMessages(current: StoredMessage[], incoming: StoredMessage[]): StoredMessage[] {
  const byId = new Map<string, StoredMessage>()
  const withoutId: StoredMessage[] = []
  for (const message of [...current, ...incoming]) {
    if (message.id) byId.set(message.id, message)
    else withoutId.push(message)
  }
  return [...byId.values(), ...withoutId].sort(
    (a, b) => (a.turn ?? 0) - (b.turn ?? 0) || (a.at ?? 0) - (b.at ?? 0),
  )
}

async function writeConversationLocked(
  entity: SessionEntity,
  sessionId: string,
  messages: StoredMessage[],
): Promise<void> {
  await writeJson(sessionConversationFile(entity, sessionId), {
    version: 1,
    sessionId,
    messages,
  } satisfies StoredConversation)
}

/** 追加消息；只写当前会话，旧会话的晚到写入直接丢弃。 */
export function appendSessionMessages(
  entity: SessionEntity,
  messages: StoredMessage[],
  expectedSessionId?: string,
): Promise<void> {
  if (!messages.length) return Promise.resolve()
  return enqueue(entityKey(entity), async () => {
    const sessionId = active.get(entityKey(entity))
    if (!sessionId || (expectedSessionId && sessionId !== expectedSessionId)) return
    const stored = await readJson<StoredConversation>(sessionConversationFile(entity, sessionId))
    if (stored && stored.sessionId !== sessionId) return
    const merged = mergeMessages(stored?.messages ?? [], messages)
    await writeConversationLocked(entity, sessionId, merged)
    const last = messages[messages.length - 1]
    if (last) noteSessionPreview(entity, last)
  })
}

/** 用一轮的完整消息覆盖该 turn（用户消息 + assistant 步骤 + 工具结果）。 */
export function replaceTurnMessages(
  entity: SessionEntity,
  turn: number,
  messages: StoredMessage[],
  expectedSessionId?: string,
): Promise<void> {
  return enqueue(entityKey(entity), async () => {
    const sessionId = active.get(entityKey(entity))
    if (!sessionId || (expectedSessionId && sessionId !== expectedSessionId)) return
    const stored = await readJson<StoredConversation>(sessionConversationFile(entity, sessionId))
    if (stored && stored.sessionId !== sessionId) return
    const kept = (stored?.messages ?? []).filter((item) => item.turn !== turn)
    const merged = mergeMessages(kept, messages)
    await writeConversationLocked(entity, sessionId, merged)
    const last = messages[messages.length - 1]
    if (last) noteSessionPreview(entity, last)
  })
}

/** 同一实体的创建/清空/保存串行；供上层组合操作使用。 */
export function withEntityLock<T>(entity: SessionEntity, job: () => Promise<T>): Promise<T> {
  return enqueue(entityKey(entity), job)
}

/** 当前会话快照（联系人面板与渲染层加载共用）。 */
export async function sessionSnapshot(entity: SessionEntity): Promise<EntitySessionSnapshot> {
  const pending = getPendingQuestion(entity)
  return {
    entity,
    sessionId: activeSessionId(entity),
    messages: await loadSessionMessages(entity),
    status: getSessionStatus(entity),
    ...(pending ? { pendingQuestion: pending } : {}),
  }
}

/** 列出实体目录下的会话目录名，供历史列表与测试使用。 */
export async function listSessionDirs(entity: SessionEntity): Promise<string[]> {
  try {
    const entries = await readdir(sessionEntityDir(entity), { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

const AGENT_ENTITY: SessionEntity = { kind: 'agent' }
const SESSION_ID_PATTERN = /^\d{8}-\d{6}-\d{3}(?:-\d+)?$/

/** 列表与恢复共用校验；拒绝路径穿越、损坏文件和不属于主 Agent 的目录。 */
async function readAgentHistory(sessionId: string) {
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('无效的历史会话 ID')
  const [meta, conversation] = await Promise.all([
    readJson<SessionMeta>(sessionMetaFile(AGENT_ENTITY, sessionId)),
    readJson<StoredConversation>(sessionConversationFile(AGENT_ENTITY, sessionId)),
  ])
  if (!meta || meta.version !== 1 || meta.id !== sessionId || meta.entity?.kind !== 'agent'
    || !Number.isFinite(Date.parse(meta.startedAt)) || !conversation || conversation.version !== 1
    || conversation.sessionId !== sessionId || !Array.isArray(conversation.messages)
    || conversation.messages.some(message => !message || typeof message.content !== 'string'
      || !['user', 'assistant'].includes(message.role))) {
    throw new Error('历史会话不存在或记录已损坏')
  }
  return { meta, conversation }
}

/** 空会话不进入历史列表；每次打开时读取磁盘，重启后仍可选择旧会话。 */
export function listAgentSessionHistory(): Promise<AgentSessionHistoryItem[]> {
  return enqueue('agent', async () => {
    const items: AgentSessionHistoryItem[] = []
    for (const sessionId of await listSessionDirs(AGENT_ENTITY)) {
      if (!SESSION_ID_PATTERN.test(sessionId)) continue
      let stored: Awaited<ReturnType<typeof readAgentHistory>>
      try { stored = await readAgentHistory(sessionId) } catch { continue }
      const messages = stored.conversation.messages
      if (!messages.length) continue
      const title = messages.find(message => message.role === 'user' && !message.internalEvent)?.content.trim()
      items.push({
        sessionId,
        title: title?.slice(0, 120) || '未命名会话',
        startedAt: stored.meta.startedAt,
        updatedAt: messages.reduce((at, message) => Math.max(at, Number.isFinite(message.at) ? message.at! : 0), Date.parse(stored.meta.startedAt)),
        messageCount: messages.length,
        current: activeSessionId(AGENT_ENTITY) === sessionId,
      })
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt || b.sessionId.localeCompare(a.sessionId))
  })
}

/** 上层先阻止新回合并确认空闲；沿用旧目录、附件和写入守卫，不复制消息。 */
export function restoreAgentSession(sessionId: string): Promise<void> {
  return enqueue('agent', async () => {
    if (getSessionStatus(AGENT_ENTITY) !== 'idle') throw new Error('请先等待主 Agent 完成或停止当前回合')
    const { meta, conversation } = await readAgentHistory(sessionId)
    const previous = activeSessionId(AGENT_ENTITY)
    if (previous === sessionId) return
    if (previous) await markEnded(AGENT_ENTITY, previous, 'switch')
    const { endedAt: _endedAt, endReason: _endReason, ...resumed } = meta
    await writeJson(sessionMetaFile(AGENT_ENTITY, sessionId), resumed)
    active.set('agent', sessionId)
    statuses.set('agent', 'idle')
    pendingQuestions.delete('agent')
    previews.delete('agent')
    const last = conversation.messages.at(-1)
    if (last) noteSessionPreview(AGENT_ENTITY, last)
  })
}

/** 测试隔离：删除整个会话根并清空内存状态。 */
export async function clearAllSessionsForTest(): Promise<void> {
  await rm(PARALLAX_PATHS.sessionsDir, { recursive: true, force: true })
  resetSessionMemoryForTest()
}

/** 模拟冷启动：保留磁盘任务，仅清空运行时指针和执行状态。 */
export function resetSessionMemoryForTest(): void {
  tasksLoaded = false
  tasks.clear()
  active.clear()
  statuses.clear()
  previews.clear()
  pendingQuestions.clear()
  locks.clear()
}
