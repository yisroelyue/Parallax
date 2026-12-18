import { clipboard, dialog, nativeImage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  ATTACHMENT_MAX_COUNT,
  maxBytesForMime,
  mimeFromPath,
  type ClipboardAttachmentResult,
  type ClipboardAttachmentItem,
  type PersistAttachmentInput,
  type PersistedAttachment,
} from '../../shared/attachments'
import { parseEntityKey } from '../../shared/session'
import { activeSessionId, ensureSession } from '../storage/session-store'
import { sessionAttachmentsDir, sessionDir } from '../storage/paths'
import { logDebug, logWarn } from './logs'
import { readWindowsClipboardFiles } from './clipboard-files'

/**
 * 聊天附件主进程服务：剪贴板读取（对齐 Flutter `parallax_clipboard_image`
 * 原生通道的 CF_HDROP / DIB 两路）、发送前落盘、历史附件缩略图、/file 选择器。
 *
 * Base64 全程只在 IPC 中传递，不写会话 JSON（与 Flutter 一致）。
 */

/** 从 Windows 剪贴板读附件：文件优先（CF_HDROP），其次位图（截图）。 */
export async function readClipboardAttachment(): Promise<ClipboardAttachmentResult> {
  let paths: string[] = []
  try { paths = readWindowsClipboardFiles() } catch (error) {
    logDebug(`[Parallax] 读取原生剪贴板文件列表失败：${String(error)}`)
  }
  if (!paths.length) paths = readClipboardFilePaths()
  if (paths.length) {
    const items: ClipboardAttachmentItem[] = []
    // 多取一项，让渲染层沿用现有的附件数量超限提示。
    for (const path of paths.slice(0, ATTACHMENT_MAX_COUNT + 1)) {
      const item = await readClipboardFile(path)
      if (item) items.push(item)
    }
    return items.length > 1 ? { kind: 'files', items } : items[0] ?? null
  }
  // 位图：截图等。toPNG 在内存完成，无需临时文件。
  const image = clipboard.readImage()
  if (image.isEmpty()) return null
  const png = image.toPNG()
  if (!png.length) return null
  const limit = maxBytesForMime('image/png')
  if (png.length > limit) {
    return {
      kind: 'too-large',
      fileName: `clipboard-${Date.now()}.png`,
      limitBytes: limit,
    }
  }
  const size = image.getSize()
  return {
    kind: 'bitmap',
    fileName: `clipboard-${Date.now()}.png`,
    mimeType: 'image/png',
    localPath: '',
    dataBase64: png.toString('base64'),
    sizeBytes: png.length,
    width: size.width,
    height: size.height,
  }
}

/**
 * 兼容来源提供的文件路径列表；Windows 多选优先走原生 CF_HDROP。
 *
 * Windows 上复制文件是 CF_HDROP，Electron 暴露为 FileNameW/FileNameA 缓冲区：
 * 常见形态是 UTF-16LE 的路径（\0 分隔），个别版本会带 DROPFILES 头，
 * 因此除了按 \0 切分，还在原始内容里正则搜 `X:\…` 兜底。
 * 最后再试 text/uri-list（部分来源只给 file:// URI）。
 */
function readClipboardFilePaths(): string[] {
  for (const format of ['FileNameW', 'FileNameA']) {
    try {
      const buffer = clipboard.readBuffer(format)
      if (!buffer.length) continue
      const raw =
        format === 'FileNameW' ? buffer.toString('utf16le') : buffer.toString('latin1')
      const parts = raw
        .split('\0')
        .map((item) => item.trim())
        .filter(Boolean)
      const direct = parts.filter((item) => /^([A-Za-z]:[\\/]|\\\\)/.test(item))
      if (direct.length) return direct
      // DROPFILES 头混在内容里时，按驱动器路径模式提取
      const embedded = /[A-Za-z]:\\[^\u0000]*/.exec(raw)
      if (embedded) return [embedded[0].trim()]
    } catch (error) {
      logDebug(`[Parallax] 读取剪贴板格式 ${format} 失败：${String(error)}`)
    }
  }
  try {
    const uri = clipboard.read('text/uri-list')
    const paths: string[] = []
    for (const line of uri?.split(/\r?\n/).filter((item) => item.startsWith('file://')) ?? []) {
      const decoded = decodeURIComponent(line.replace(/^file:\/\//, ''))
      // file:///C:/x → /C:/x → C:\x
      const normalized = decoded.replace(/^\/(?=[A-Za-z]:)/, '')
      if (/^([A-Za-z]:[\\/]|\\\\)/.test(normalized)) {
        paths.push(normalized.replaceAll('/', '\\'))
      }
    }
    return paths
  } catch {
    // 无 uri-list 或解码失败
  }
  return []
}

/** 单个剪贴板文件的类型和大小校验。 */
async function readClipboardFile(path: string): Promise<ClipboardAttachmentItem | null> {
  const fileName = basename(path)
  const mimeType = mimeFromPath(path)
  if (!mimeType) return { kind: 'unsupported', fileName }
  try {
    const info = await stat(path)
    const limit = maxBytesForMime(mimeType)
    if (info.size > limit) return { kind: 'too-large', fileName, limitBytes: limit }
    const data = await readFile(path)
    if (data.length > limit) return { kind: 'too-large', fileName, limitBytes: limit }
    return { kind: 'file', fileName, mimeType, localPath: path, dataBase64: data.toString('base64'), sizeBytes: data.length }
  } catch (error) {
    logWarn(`[Parallax] 读取剪贴板文件失败：${String(error)}`)
    return null
  }
}

/** 剪贴板纯文本（Ctrl+V 无附件时的手动粘贴回退）。 */
export function readClipboardText(): string {
  return clipboard.readText()
}

/**
 * 把附件写入实体当前会话的 `attachments/{id}.{ext}`，返回相对会话目录的路径。
 * 失败不阻塞发送：空路径表示落盘失败，调用方剔除该附件。
 */
export async function persistAttachments(
  entityKey: string,
  items: PersistAttachmentInput[],
): Promise<PersistedAttachment[]> {
  if (!items.length) return []
  const entity = parseEntityKey(entityKey)
  if (!entity) return items.map((item) => ({ id: item.id, localPath: '' }))
  const sessionId = await ensureSession(entity)
  const root = sessionDir(entity, sessionId)
  const dir = sessionAttachmentsDir(entity, sessionId)
  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    logWarn(`[Parallax] 创建附件目录失败：${String(error)}`)
    return items.map((item) => ({ id: item.id, localPath: '' }))
  }
  const result: PersistedAttachment[] = []
  for (const item of items) {
    if (item.localPath && isAbsolute(item.localPath) && item.localPath.startsWith(dir)) {
      result.push({ id: item.id, localPath: relative(root, item.localPath) })
      continue
    }
    const ext = extFor(item.fileName, item.mimeType)
    const target = join(dir, `${item.id}.${ext}`)
    // 发送时渲染层与主进程会先后写同一个附件文件；先写临时文件再 rename，
    // 避免缩略图/读原图请求读到被截断的半成品（表现为气泡里一直显示「!」）。
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      const expected = await expectedBytes(item)
      if (expected < 0) throw new Error('源文件与内容均不可用')
      // 同一附件的第二次落盘：目标文件已完整存在时直接复用，不再覆盖。
      if ((await fileSize(target)) === expected) {
        result.push({ id: item.id, localPath: relative(root, target) })
        continue
      }
      if (item.localPath && isAbsolute(item.localPath) && existsSync(item.localPath)) {
        await copyFile(item.localPath, temp)
      } else if (item.dataBase64) {
        await writeFile(temp, Buffer.from(item.dataBase64, 'base64'))
      }
      await rename(temp, target)
      result.push({ id: item.id, localPath: relative(root, target) })
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      logWarn(`[Parallax] 附件落盘失败：${String(error)}`)
      result.push({ id: item.id, localPath: '' })
    }
  }
  return result
}

/** 待写入内容的字节数；源文件与内联内容都不可用时返回 -1。 */
async function expectedBytes(item: PersistAttachmentInput): Promise<number> {
  if (item.localPath && isAbsolute(item.localPath)) {
    try {
      return (await stat(item.localPath)).size
    } catch {
      // 源文件不可读时回退到内联内容
    }
  }
  return item.dataBase64 ? Buffer.byteLength(item.dataBase64, 'base64') : -1
}

/** 文件大小；不存在或不可读返回 -1。 */
async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return -1
  }
}

/**
 * 把消息里的相对附件路径解析为当前会话目录下的绝对路径。
 * 只允许落在当前会话目录内；绝对路径按原样兼容旧数据。
 */
export function resolveSessionAsset(entityKey: string, localPath: string): string | null {
  if (!localPath) return null
  if (isAbsolute(localPath)) return existsSync(localPath) ? localPath : null
  const entity = parseEntityKey(entityKey)
  if (!entity) return null
  const sessionId = activeSessionId(entity)
  if (!sessionId) return null
  const root = resolve(sessionDir(entity, sessionId))
  const target = resolve(root, localPath)
  if (target !== root && !target.startsWith(`${root}${sep}`)) return null
  return existsSync(target) ? target : null
}

/** 持久化文件扩展名：优先保留原始扩展名（.md/.csv 等对用户有意义）。 */
function extFor(fileName: string, mimeType: string): string {
  const ext = extname(fileName).replace(/^\./, '').toLowerCase()
  if (ext) return ext
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    case 'application/pdf':
      return 'pdf'
    case 'text/plain':
      return 'txt'
    default:
      return 'png'
  }
}

/**
 * 历史附件缩略图：读本地文件并缩到 320 宽返回 data URL。
 * 非图片返回 null（气泡里显示类型图标）；文件失效也返回 null。
 */
export function readAttachmentThumbnail(entityKey: string, localPath: string): string | null {
  const resolved = resolveSessionAsset(entityKey, localPath)
  if (!resolved) return null
  const image = nativeImage.createFromPath(resolved)
  if (image.isEmpty()) return null
  const size = image.getSize()
  const resized = size.width > 320 ? image.resize({ width: 320 }) : image
  return resized.toDataURL()
}

/**
 * 读取附件原始内容（/retry 重发历史附件用）。
 * 文件失效或超过 20MB（PDF 上限）返回 null。
 */
export async function readAttachmentContent(
  entityKey: string,
  localPath: string,
): Promise<{ dataBase64: string; sizeBytes: number } | null> {
  const resolved = resolveSessionAsset(entityKey, localPath)
  if (!resolved) return null
  try {
    const info = await stat(resolved)
    if (info.size > maxBytesForMime('application/pdf')) return null
    const data = await readFile(resolved)
    return { dataBase64: data.toString('base64'), sizeBytes: data.length }
  } catch (error) {
    logWarn(`[Parallax] 读取附件失败：${String(error)}`)
    return null
  }
}

/** 用系统默认程序打开非图片附件；失败返回 false。 */
export async function openAttachmentFile(entityKey: string, localPath: string): Promise<boolean> {
  const resolved = resolveSessionAsset(entityKey, localPath)
  if (!resolved) return false
  const error = await shell.openPath(resolved)
  return !error
}

/**
 * /file：选择任意文件并返回绝对路径；取消返回 null。
 */
export async function pickFile(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: '选择文件',
    properties: ['openFile'],
  })
  if (result.canceled || !result.filePaths.length) return null
  return result.filePaths[0]
}
