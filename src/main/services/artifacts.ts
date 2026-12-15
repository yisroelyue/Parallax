import { promises as fs } from 'node:fs'
import { watch, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'
import { app, shell } from 'electron'
import { IPC } from '../../shared/channels'
import { PARALLAX_PATHS } from '../storage/paths'
import { broadcast } from '../windows/manager'
import type { ArtifactFile } from '../../shared/types'

export interface AddArtifactInput {
  name: string
  content: string
}

let watcher: FSWatcher | null = null
let changeTimer: ReturnType<typeof setTimeout> | null = null
const newArtifactListeners = new Set<(item: ArtifactFile) => void>()
const knownArtifacts = new Map<string, number>()
let artifactsInitialized = false

export function onNewArtifact(listener: (item: ArtifactFile) => void): () => void {
  newArtifactListeners.add(listener)
  return () => newArtifactListeners.delete(listener)
}

function reportNewArtifacts(items: ArtifactFile[], initial = false): void {
  const current = new Set(items.map(item => item.name))
  for (const item of items) {
    if (!initial && !knownArtifacts.has(item.name)) {
      for (const listener of newArtifactListeners) listener(item)
    }
    knownArtifacts.set(item.name, item.updatedAt)
  }
  for (const name of knownArtifacts.keys()) if (!current.has(name)) knownArtifacts.delete(name)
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
        void listArtifacts().then(items => reportNewArtifacts(items)).catch(() => undefined)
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
    .filter((entry) => entry.isFile() || entry.isDirectory())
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
  if (!artifactsInitialized) {
    reportNewArtifacts(sorted, true)
    artifactsInitialized = true
  }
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
  if (!knownArtifacts.has(name)) {
    for (const listener of newArtifactListeners) listener(item)
  }
  knownArtifacts.set(name, item.updatedAt)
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
