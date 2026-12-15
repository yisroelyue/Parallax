import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { activeSessionId } from '../storage/session-store'
import { sessionRequestsFile, sessionEntityDir } from '../storage/paths'
import { readSessionLogs } from './session-log'
import { SESSION_CONFIG } from './sessions/config'
import { entityKey, type SessionEntity } from '../../shared/session'
import type { TraceRecord } from '../../shared/types'

/**
 * 请求报文（trace）：某条会话与 LLM 之间的完整请求/回复，一行一条 JSON。
 * 只有 request / reply 两种落盘记录；agent.error 只写 logs.jsonl，
 * 读取时合并成 TraceRecord，保持「查看轨迹」页兼容。
 */

export type TraceScope =
  | { kind: 'session'; entity: SessionEntity; turn: number; sessionId?: string }
  | { kind: 'none' }

/** 不写轨迹：测试 judge 等外部调用用它，避免污染用户数据。 */
export const NO_TRACE: TraceScope = { kind: 'none' }

/** 超过这个长度的纯 base64 字符串按内联载荷省略（图片等）。 */
const INLINE_PAYLOAD_MIN_CHARS = 1024

const queues = new Map<string, Promise<unknown>>()

/** 删除任务前等待已排队轨迹落盘。 */
export async function flushSessionTrace(entity: SessionEntity): Promise<void> {
  const root = `${sessionEntityDir(entity)}${sep}`
  await Promise.all([...queues].filter(([file]) => file.startsWith(root)).map(([, pending]) => pending))
}

function serial<T>(file: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(file) ?? Promise.resolve()
  const next = previous.then(work, work)
  queues.set(
    file,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

/** 作用域 → 当前会话的 requests.jsonl；没有当前会话时不落盘。 */
function scopeFile(scope: TraceScope): string | null {
  if (scope.kind === 'none') return null
  const sessionId = scope.sessionId ?? activeSessionId(scope.entity)
  if (!sessionId) return null
  return sessionRequestsFile(scope.entity, sessionId)
}

function isSecretKey(key: string): boolean {
  return /^(api.?key|authorization|access.?token|refresh.?token|password)$/i.test(key)
}

/**
 * 落盘前脱敏：密钥字段整体替换；内联图片等 base64 载荷只留长度。
 * 正文与普通字符串一律完整保留，不做长度截断。
 */
function sanitize(value: unknown, key = ''): unknown {
  if (isSecretKey(key)) return '[redacted]'
  if (typeof value === 'string') {
    if (/^(url|image_url)$/i.test(key) && value.startsWith('data:')) {
      return `[内联载荷已省略；${value.length} 字符]`
    }
    if (
      /^(data|base64)$/i.test(key) &&
      value.length > INLINE_PAYLOAD_MIN_CHARS &&
      /^[A-Za-z0-9+/=\r\n]+$/.test(value)
    ) {
      return `[内联载荷已省略；${value.length} 字符]`
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([name, child]) => [name, sanitize(child, name)]),
    )
  }
  return value
}

/** 单条记录超过安全阀时保留元数据、替换正文，并标记 truncated。 */
function capRecord(record: Record<string, unknown>): Record<string, unknown> {
  const bytes = Buffer.byteLength(JSON.stringify(record), 'utf8')
  const max = SESSION_CONFIG.requestRecordMaxBytes
  if (bytes <= max) return record
  const notice = `[已省略：单条轨迹记录 ${bytes} 字节，超过 ${max} 字节上限]`
  const capped: Record<string, unknown> = { ...record, truncated: true, originalBytes: bytes }
  if ('body' in capped) capped.body = notice
  if ('content' in capped) capped.content = notice
  if ('toolCalls' in capped) capped.toolCalls = []
  return capped
}

async function appendRecord(file: string, record: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify(capRecord(record))}\n`, 'utf8')
}

export interface TraceRequestInput {
  provider: 'openai' | 'anthropic'
  url: string
  model: string
  body: unknown
}

/** 追加一条请求记录。 */
export function appendTraceRequest(scope: TraceScope, input: TraceRequestInput): Promise<void> {
  const file = scopeFile(scope)
  if (!file || scope.kind === 'none') return Promise.resolve()
  const record: Record<string, unknown> = {
    entity: entityKey(scope.entity),
    turn: scope.turn,
    at: new Date().toISOString(),
    type: 'request',
    provider: input.provider,
    url: input.url,
    model: input.model,
    body: sanitize(input.body),
  }
  return serial(file, async () => {
    try {
      await appendRecord(file, record)
    } catch {
      // 轨迹写入失败不影响对话
    }
  })
}

export interface TraceReplyInput {
  content: string
  toolCalls: unknown[]
  usage: unknown
  durationMs: number
  error?: { code?: string; message: string }
}

/** 追加一条回复记录；请求失败也写 reply（带 error）。 */
export function appendTraceReply(scope: TraceScope, input: TraceReplyInput): Promise<void> {
  const file = scopeFile(scope)
  if (!file || scope.kind === 'none') return Promise.resolve()
  const record: Record<string, unknown> = {
    entity: entityKey(scope.entity),
    turn: scope.turn,
    at: new Date().toISOString(),
    type: 'reply',
    content: input.content,
    toolCalls: input.toolCalls,
    usage: input.usage ?? null,
    durationMs: input.durationMs,
    ...(input.error ? { error: input.error } : {}),
  }
  return serial(file, async () => {
    try {
      await appendRecord(file, record)
    } catch {
      // 轨迹写入失败不影响对话
    }
  })
}

async function readRecords(file: string): Promise<TraceRecord[]> {
  await queues.get(file)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return []
  }
  const records: TraceRecord[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed) as Partial<TraceRecord> & Record<string, unknown>
      if (value && typeof value.type === 'string' && typeof value.at === 'string') {
        delete value.apiKey
        records.push(value as TraceRecord)
      }
    } catch {
      // 单行损坏跳过
    }
  }
  return records
}

/**
 * 读取当前会话的请求报文，并把 logs.jsonl 里的错误映射成 agent.error，
 * 按时间合并后返回（「查看轨迹」）。
 */
export async function readSessionTrace(entity: SessionEntity): Promise<TraceRecord[]> {
  const sessionId = activeSessionId(entity)
  if (!sessionId) return []
  const [records, logs] = await Promise.all([
    readRecords(sessionRequestsFile(entity, sessionId)),
    readSessionLogs(entity, 1000),
  ])
  const errors: TraceRecord[] = logs
    .filter((entry) => entry.kind === 'error')
    .map((entry) => {
      const data = (entry.data ?? {}) as { turn?: unknown; code?: unknown }
      return {
        at: entry.at,
        type: 'agent.error',
        entity: entityKey(entity),
        ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
        ...(typeof data.code === 'string' ? { code: data.code } : {}),
        message: entry.message,
      }
    })
  return [...records, ...errors].sort((a, b) => a.at.localeCompare(b.at))
}
