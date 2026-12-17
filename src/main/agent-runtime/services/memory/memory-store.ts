import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import type { MemoryItem, MemoryKind, MemoryStatus } from '../../../../shared/types.js'
import { PARALLAX_PATHS } from '../../../storage/paths.js'

/**
 * 记忆库：`~/.parallax/memory/memory.sqlite`（node:sqlite）。
 *
 * 动态 import + 失败降级：SQLite 不可用时记忆工具返回明确错误，
 * 但不影响对话主流程。
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  sourceSegment TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  supersedes TEXT,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS idx_memory_status ON memory(status);
CREATE INDEX IF NOT EXISTS idx_memory_kind ON memory(kind);
`

let dbPromise: Promise<DatabaseSync | null> | null = null
let openError: string | null = null

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function mapRow(row: Record<string, unknown>): MemoryItem {
  const status = asString(row.status)
  return {
    id: asString(row.id),
    kind: asString(row.kind) as MemoryKind,
    content: asString(row.content),
    sourceSegment: asString(row.sourceSegment) || undefined,
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    supersedes: asString(row.supersedes) || undefined,
    status: (status || 'active') as MemoryStatus,
  }
}

async function openDatabase(): Promise<DatabaseSync | null> {
  try {
    await mkdir(PARALLAX_PATHS.memoryDir, { recursive: true })
    const { DatabaseSync: Database } = await loadSqlite()
    const db = new Database(PARALLAX_PATHS.memoryDbFile)
    db.exec(SCHEMA)
    // 分类已收敛为 preference/reference：activity 与更早的旧分类（constraint/fact/decision）
    // 按用户要求直接清除，不做迁移。幂等操作，每次打开库都执行，避免无效 kind 残留在界面与筛选里。
    db.exec("DELETE FROM memory WHERE kind NOT IN ('preference', 'reference')")
    openError = null
    return db
  } catch (error) {
    openError = error instanceof Error ? error.message : String(error)
    return null
  }
}

async function loadSqlite(): Promise<typeof import('node:sqlite')> {
  const emitWarning = process.emitWarning
  // 仅在加载期间过滤 SQLite 的实验性提示，其他警告仍交给 Node 正常输出。
  process.emitWarning = (warning: string | Error, ...args: unknown[]): void => {
    if (
      warning === 'SQLite is an experimental feature and might change at any time' &&
      args[0] === 'ExperimentalWarning'
    ) return
    Reflect.apply(emitWarning, process, [warning, ...args])
  }
  try {
    return await import('node:sqlite')
  } finally {
    process.emitWarning = emitWarning
  }
}

function database(): Promise<DatabaseSync | null> {
  dbPromise ??= openDatabase()
  return dbPromise
}

/** 释放 SQLite 文件句柄，供宿主退出或隔离测试清理数据目录。 */
export async function closeMemoryStore(): Promise<void> {
  const db = await dbPromise
  db?.close()
  dbPromise = null
  openError = null
}

export function memoryStoreStatus(): { available: boolean; error?: string } {
  return openError ? { available: false, error: openError } : { available: true }
}

export async function listMemories(
  kind?: MemoryKind,
  includeInactive = false,
): Promise<MemoryItem[]> {
  const db = await database()
  if (!db) return []
  try {
    const clauses: string[] = []
    const values: string[] = []
    if (!includeInactive) clauses.push("status = 'active'")
    if (kind) {
      clauses.push('kind = ?')
      values.push(kind)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = db
      .prepare(`SELECT * FROM memory ${where} ORDER BY updatedAt DESC`)
      .all(...values)
    return rows.map((row) => mapRow(row as Record<string, unknown>))
  } catch {
    return []
  }
}

export async function getMemory(id: string): Promise<MemoryItem | null> {
  const db = await database()
  if (!db) return null
  try {
    const row = db.prepare('SELECT * FROM memory WHERE id = ?').get(id)
    return row ? mapRow(row as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function insertMemory(item: MemoryItem): Promise<void> {
  const db = await database()
  if (!db) throw new Error('记忆库不可用')
  db.prepare(
    `INSERT INTO memory
      (id, kind, content, sourceSegment, createdAt, updatedAt, supersedes, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    item.id,
    item.kind,
    item.content,
    item.sourceSegment ?? null,
    item.createdAt,
    item.updatedAt,
    item.supersedes ?? null,
    item.status,
  )
}

export async function updateMemory(
  id: string,
  patch: Partial<Pick<MemoryItem, 'content' | 'kind' | 'sourceSegment' | 'status' | 'supersedes'>>,
): Promise<MemoryItem | null> {
  const current = await getMemory(id)
  if (!current) return null
  const db = await database()
  if (!db) return null
  const next: MemoryItem = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  }
  try {
    db.prepare(
      `UPDATE memory SET kind = ?, content = ?, sourceSegment = ?, updatedAt = ?,
        supersedes = ?, status = ? WHERE id = ?`,
    ).run(
      next.kind,
      next.content,
      next.sourceSegment ?? null,
      next.updatedAt,
      next.supersedes ?? null,
      next.status,
      id,
    )
    return next
  } catch {
    return null
  }
}

export async function deleteMemory(id: string): Promise<void> {
  const db = await database()
  if (!db) return
  try {
    db.prepare('DELETE FROM memory WHERE id = ?').run(id)
  } catch {
    // 删除失败静默，界面可重试
  }
}

/** 物理清空全部记忆（记忆页「清空全部记忆」与测试隔离共用）。 */
export async function clearAllMemories(): Promise<void> {
  const db = await database()
  if (!db) return
  try {
    db.prepare('DELETE FROM memory').run()
  } catch {
    // 清空失败静默
  }
}

export function newMemoryId(): string {
  return `mem-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
}
