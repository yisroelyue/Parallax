import { randomInt } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PARALLAX_PATHS } from '../storage/paths'

/**
 * Agent 文件改动备份：写类工具执行前记录原内容，`/rollback` 还原最近一次。
 *
 * 磁盘结构与 Flutter `FileUndoService` 一致：
 * `~/.parallax/undo/manifest.json` 保存记录数组（紧凑 JSON），
 * 备份文件为 `undo_{microseconds}.bin`，最多保留 50 条。
 *
 * Electron 版所有窗口的 Agent 工具都跑在主进程，因此使用单一 scope，
 * 不再像 Flutter 那样按 engine 隔离。
 */

export type UndoType = 'edit' | 'create' | 'delete'

interface UndoRecord {
  path: string
  type: UndoType
  scope: string
  backup?: string
  time: string
}

const MAX_RECORDS = 50
const SCOPE_ID = `electron_${Date.now()}_${randomInt(0, 1_000_000)}`

let records: UndoRecord[] | null = null

function manifestFile(): string {
  return join(PARALLAX_PATHS.undoDir, 'manifest.json')
}

async function loadRecords(): Promise<UndoRecord[]> {
  if (records) return records
  try {
    const decoded = JSON.parse(await readFile(manifestFile(), 'utf8'))
    records = Array.isArray(decoded)
      ? decoded.filter(
          (item): item is UndoRecord =>
            item !== null &&
            typeof item === 'object' &&
            typeof item.path === 'string' &&
            typeof item.type === 'string',
        )
      : []
  } catch {
    records = []
  }
  return records
}

async function flush(): Promise<void> {
  if (!records) return
  try {
    await mkdir(PARALLAX_PATHS.undoDir, { recursive: true })
    await writeFile(manifestFile(), JSON.stringify(records), 'utf8')
  } catch {
    // 记录写失败不阻塞工具本身
  }
}

async function deleteBackupFile(backup: string | undefined): Promise<void> {
  if (!backup) return
  try {
    await rm(backup, { force: true })
  } catch {
    // 忽略清理失败
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function record(path: string, type: UndoType, backup?: string): Promise<void> {
  const list = await loadRecords()
  list.push({
    path,
    type,
    scope: SCOPE_ID,
    ...(backup ? { backup } : {}),
    time: new Date().toISOString(),
  })
  while (list.length > MAX_RECORDS) {
    const oldest = list.shift()
    await deleteBackupFile(oldest?.backup)
  }
  await flush()
}

async function backup(path: string, type: UndoType): Promise<void> {
  try {
    if (!(await exists(path))) return
    await mkdir(PARALLAX_PATHS.undoDir, { recursive: true })
    const backupPath = join(
      PARALLAX_PATHS.undoDir,
      `undo_${BigInt(Date.now()) * 1000n + BigInt(randomInt(0, 1000))}.bin`,
    )
    // 字节级复制，二进制文件也能还原
    await copyFile(path, backupPath)
    await record(path, type, backupPath)
  } catch {
    // 备份失败不阻塞工具本身
  }
}

/** 修改/覆盖文件前调用（edit_file、create_file 的 overwrite）。 */
export function recordEdit(path: string): Promise<void> {
  return backup(path, 'edit')
}

/** 新建文件前调用（create_file）：回滚 = 删除该文件。 */
export function recordCreate(path: string): Promise<void> {
  return record(path, 'create')
}

/** 删除文件前调用：备份内容，回滚 = 恢复。 */
export function recordDelete(path: string): Promise<void> {
  return backup(path, 'delete')
}

async function restore(
  backupPath: string | undefined,
  path: string,
  okLabel: string,
): Promise<{ result: string; restored: boolean }> {
  if (!backupPath || !(await exists(backupPath))) {
    return { result: `回滚失败：备份内容丢失（${path}）。`, restored: false }
  }
  await copyFile(backupPath, path)
  return { result: `${okLabel}: ${path}`, restored: true }
}

/** 还原最近一次改动，返回可直接展示给用户的中文描述。 */
export async function undoLast(): Promise<string> {
  const list = await loadRecords()
  let index = -1
  for (let cursor = list.length - 1; cursor >= 0; cursor -= 1) {
    if (list[cursor].scope === SCOPE_ID) {
      index = cursor
      break
    }
  }
  if (index < 0) return '当前窗口没有可回滚的文件改动。'

  const [current] = list.splice(index, 1)
  await flush()

  const { path, type, backup: backupPath } = current
  let restored = false
  let result: string
  try {
    if (type === 'edit') {
      const outcome = await restore(backupPath, path, '已回滚文件修改')
      result = outcome.result
      restored = outcome.restored
    } else if (type === 'create') {
      await rm(path, { force: true })
      result = `已回滚（删除新建文件）: ${path}`
      restored = true
    } else if (type === 'delete') {
      const outcome = await restore(backupPath, path, '已恢复被删除的文件')
      result = outcome.result
      restored = outcome.restored
    } else {
      result = `回滚失败：未知的改动类型（${path}）。`
    }
  } catch (error) {
    result = `回滚失败: ${String(error)}`
  }

  // 还原成功才清理备份；失败时保留以供排查/重试
  if (restored) await deleteBackupFile(backupPath)
  return result
}
