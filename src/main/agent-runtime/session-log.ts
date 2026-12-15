import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { activeSessionId } from '../storage/session-store'
import { sessionLogsFile, sessionEntityDir } from '../storage/paths'
import type { SessionEntity, SessionLogEntry } from '../../shared/session'

/**
 * 会话日志：每个会话目录下 `logs.jsonl`，一行一事件。
 * 与对话原文、请求报文同生命周期；清空换会话目录后自动写新文件。
 */

const MESSAGE_MAX_CHARS = 32_000
const DATA_MAX_CHARS = 16_000

const seqCache = new Map<string, number>()
const queues = new Map<string, Promise<unknown>>()

/** 删除任务前等待已排队日志落盘，防止删除后的晚写重建目录。 */
export async function flushSessionLogs(entity: SessionEntity): Promise<void> {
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

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n…（已截断，原 ${value.length} 字符）` : value
}

function clipData(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    const text = JSON.stringify(value)
    if (text.length <= DATA_MAX_CHARS) return value
    return { truncated: true, originalChars: text.length, preview: text.slice(0, DATA_MAX_CHARS) }
  } catch {
    return String(value)
  }
}

async function nextSeqFromFile(file: string): Promise<number> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return 0
  }
  let max = 0
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed) as { seq?: unknown }
      if (typeof value.seq === 'number' && value.seq > max) max = value.seq
    } catch {
      // 单行损坏跳过
    }
  }
  return max
}

/** 追加一条会话日志；没有当前会话时静默丢弃。 */
export function appendSessionLog(
  entity: SessionEntity,
  entry: Omit<SessionLogEntry, 'seq' | 'at'>,
): Promise<SessionLogEntry | null> {
  const sessionId = activeSessionId(entity)
  if (!sessionId) return Promise.resolve(null)
  const file = sessionLogsFile(entity, sessionId)
  return serial(file, async () => {
    let seq = seqCache.get(file)
    if (seq === undefined) seq = await nextSeqFromFile(file)
    seq += 1
    seqCache.set(file, seq)
    const stored: SessionLogEntry = {
      ...entry,
      seq,
      at: new Date().toISOString(),
      message: clip(entry.message, MESSAGE_MAX_CHARS),
      ...(entry.data !== undefined ? { data: clipData(entry.data) } : {}),
    }
    try {
      await mkdir(dirname(file), { recursive: true })
      await appendFile(file, `${JSON.stringify(stored)}\n`, 'utf8')
      return stored
    } catch {
      // 日志写入失败不影响对话
      return null
    }
  })
}

/** 全量读取当前会话日志；文件不存在或损坏行返回能读到的部分。 */
export async function readSessionLogs(
  entity: SessionEntity,
  limit = 200,
): Promise<SessionLogEntry[]> {
  const sessionId = activeSessionId(entity)
  if (!sessionId) return []
  const file = sessionLogsFile(entity, sessionId)
  await queues.get(file)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return []
  }
  const entries: SessionLogEntry[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed) as SessionLogEntry
      if (value && typeof value.seq === 'number' && typeof value.kind === 'string') entries.push(value)
    } catch {
      // 单行损坏跳过
    }
  }
  return entries.slice(-Math.max(1, limit))
}
