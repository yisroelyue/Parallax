import { promises as fs } from 'node:fs'
import { watch, type FSWatcher } from 'node:fs'
import { basename, join, isAbsolute, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ToolContext } from '../agent-runtime/tools/types'
import { app, shell } from 'electron'
import { IPC } from '../../shared/channels'
import { PARALLAX_PATHS } from '../storage/paths'
import { broadcast } from '../windows/manager'
import type { ArtifactFile } from '../../shared/types'

export interface AddArtifactInput {
  name: string
  content: string
}

/** 复制已完成的普通文件并原子替换目标，保留源文件供后续编辑。 */
export async function deliverArtifact(source: string, name: string, ctx: Pick<ToolContext, 'undo' | 'signal'> = {}): Promise<ArtifactFile> {
  if (!isAbsolute(source)) throw new Error('成品源文件必须使用绝对路径')
  name = name.trim()
  if (!name || name !== basename(name) || /[\\/:\0<>"|?*]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
    throw new Error('成品文件名无效')
  }
  const path = join(PARALLAX_PATHS.artifactsDir, name)
  if (resolve(source) === resolve(path)) throw new Error('请先在临时目录完成制作，再交付到成品库')
  if (!(await fs.stat(source)).isFile()) throw new Error('仅支持交付普通文件')
  await fs.mkdir(PARALLAX_PATHS.artifactsDir, { recursive: true })
  let exists = false
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('目标必须是普通文件')
    exists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const staging = join(PARALLAX_PATHS.artifactsDir, '.delivery-' + randomUUID())
  try {
    ctx.signal?.throwIfAborted()
    await fs.copyFile(source, staging)
    await (exists ? ctx.undo?.recordEdit(path) : ctx.undo?.recordCreate(path))
    ctx.signal?.throwIfAborted()
    await fs.rename(staging, path)
  } finally {
    await fs.unlink(staging).catch(() => undefined)
  }
  const stat = await fs.stat(path)
  const item: ArtifactFile = { name, path, kind: 'file', updatedAt: stat.mtimeMs, sizeBytes: stat.size }
  broadcast(IPC.artifactsChanged, item)
  for (const listener of artifactChangeListeners) listener(item, exists ? 'updated' : 'created')
  return item
}

let watcher: FSWatcher | null = null
let changeTimer: ReturnType<typeof setTimeout> | null = null
/** 显式交付结果：目标不存在为 created，覆盖为 updated。 */
export type ArtifactChange = 'created' | 'updated'
const artifactChangeListeners = new Set<(item: ArtifactFile, change: ArtifactChange) => void>()

export function onArtifactDelivered(listener: (item: ArtifactFile, change: ArtifactChange) => void): () => void {
  artifactChangeListeners.add(listener)
  return () => artifactChangeListeners.delete(listener)
}

/** 只监听成品目录根层，合并连续的文件系统事件。 */
function watchArtifacts(): void {
  if (watcher) return
  try {
    const active = watch(PARALLAX_PATHS.artifactsDir, () => {
      if (changeTimer) clearTimeout(changeTimer)
      changeTimer = setTimeout(() => {
        changeTimer = null
        broadcast(IPC.artifactsChanged, undefined)
      }, 200)
    })
    watcher = active
    active.on('error', () => {
      active.close()
      if (watcher === active) watcher = null
    })
    app.once('before-quit', () => {
      if (changeTimer) clearTimeout(changeTimer)
      active.close()
      if (watcher === active) watcher = null
    })
  } catch {
    // 系统不支持目录监听时仍可用面板上的手动刷新。
  }
}

/** 展示成品目录根层的普通文件和文件夹。 */
export async function listArtifacts(): Promise<ArtifactFile[]> {
  await fs.mkdir(PARALLAX_PATHS.artifactsDir, { recursive: true })
  watchArtifacts()
  const entries = await fs.readdir(PARALLAX_PATHS.artifactsDir, { withFileTypes: true })
  const files = await Promise.all(entries
    .filter((entry) => !entry.name.startsWith('.delivery-') && (entry.isFile() || entry.isDirectory()))
    .map(async (entry) => {
      const path = join(PARALLAX_PATHS.artifactsDir, entry.name)
      const stat = await fs.stat(path)
      return {
        name: entry.name, path,
        kind: entry.isDirectory() ? 'directory' as const : 'file' as const,
        updatedAt: stat.mtimeMs, sizeBytes: entry.isFile() ? stat.size : 0,
      }
    }))
  const sorted = files.sort((a, b) => b.updatedAt - a.updatedAt)
  return sorted
}

/** 将 LLM 产物写入 ~/.parallax/artifacts/；同名文件会更新。 */
export async function addArtifact(input: AddArtifactInput): Promise<ArtifactFile> {
  const name = input.name.trim()
  if (!name || name !== basename(name) || /[\\/:\0]/.test(name) || name === '.' || name === '..') {
    throw new Error('成品文件名无效')
  }
  if (typeof input.content !== 'string') throw new Error('成品内容必须是文本')

  await fs.mkdir(PARALLAX_PATHS.artifactsDir, { recursive: true })
  const path = join(PARALLAX_PATHS.artifactsDir, name)
  await fs.writeFile(path, input.content, 'utf8')
  const stat = await fs.stat(path)
  const item: ArtifactFile = { name, path, kind: 'file', updatedAt: stat.mtimeMs, sizeBytes: stat.size }
  broadcast(IPC.artifactsChanged, item)
  return item
}

/** 用系统默认程序打开文件，或在文件管理器中打开文件夹。 */
export async function openArtifact(name: string): Promise<boolean> {
  if (!name || name !== basename(name) || /[\\/:\0]/.test(name)) return false
  const path = join(PARALLAX_PATHS.artifactsDir, name)
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() && !stat.isDirectory()) return false
    return (await shell.openPath(path)) === ''
  } catch {
    return false
  }
}

/** 删除成品目录根层的文件或文件夹（文件夹递归删除，不可恢复）。 */
export async function deleteArtifact(name: string): Promise<boolean> {
  if (!name || name !== basename(name) || /[\\/:\0]/.test(name)) return false
  const path = join(PARALLAX_PATHS.artifactsDir, name)
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() && !stat.isDirectory()) return false
    await fs.rm(path, {recursive: true})
    // watcher 也会广播，这里显式广播一次保证 UI 立即刷新（与 addArtifact 一致）
    broadcast(IPC.artifactsChanged, undefined)
    return true
  } catch {
    return false
  }
}

/** 在系统文件管理器中打开成品目录。 */
export async function openArtifactsDirectory(): Promise<boolean> {
  await fs.mkdir(PARALLAX_PATHS.artifactsDir, { recursive: true })
  return (await shell.openPath(PARALLAX_PATHS.artifactsDir)) === ''
}
