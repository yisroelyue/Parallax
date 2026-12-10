import { mkdir, readdir, rm } from 'node:fs/promises'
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
  type EntitySessionSnapshot,
  type SessionEntity,
  type SessionStatus,
  type SessionSummary,
} from '../../shared/session'
import type { AgentQuestion } from '../../shared/agent-protocol'
import type { StoredConversation, StoredMessage } from '../../shared/chat'

/**
 * 会话存储唯一入口。
 *
 * 布局：`~/.parallax/sessions/<entity>/<YYYYMMDD-HHmmss-SSS>/`，一个会话一个时间戳目录。
 * 当前会话 id 只保存在进程内存里；清空 = 给旧目录写结束标记 + 新建一个目录。
 * 没有 state.json / generation：会话 id 本身就是写入守卫，换 id 后旧写入自然失效。
 */

export interface SessionMeta {
  version: number
  id: string
  entity: SessionEntity
  startedAt: string
  endedAt?: string
  endReason?: 'manual' | 'idle'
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

async function markEnded(entity: SessionEntity, sessionId: string, reason: 'manual' | 'idle'): Promise<void> {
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

/** 列出实体目录下的会话目录名（测试 / 未来历史 UI 用）。 */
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

/** 测试隔离：删除整个会话根并清空内存状态。 */
export async function clearAllSessionsForTest(): Promise<void> {
  await rm(PARALLAX_PATHS.sessionsDir, { recursive: true, force: true })
  active.clear()
  statuses.clear()
  previews.clear()
  pendingQuestions.clear()
  locks.clear()
}
