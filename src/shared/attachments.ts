/**
 * 聊天附件共用常量与类型：主进程（剪贴板读取、落盘）与渲染层（附件条、发送）
 * 共用，避免两套上限/类型表漂移。数值对齐 Flutter `ChatAttachmentController`
 * 与 `ClipboardImageService`。
 */

/** 最多同时附 4 个 */
export const ATTACHMENT_MAX_COUNT = 4

/** 用户未补充说明时的默认提问文案（对齐 Flutter `_defaultImagePrompt`）。 */
export const DEFAULT_IMAGE_PROMPT = '分析图中内容。'

/** 混合/纯文档附件时用户未补充说明的默认提问文案。 */
export const DEFAULT_ATTACHMENT_PROMPT = '请分析这些附件的内容'

/** 按附件构成选默认提问：纯图片走图片文案，含文档走通用文案。 */
export function defaultPromptFor(mimeTypes: string[]): string {
  return mimeTypes.every((mime) => mime.startsWith('image/'))
    ? DEFAULT_IMAGE_PROMPT
    : DEFAULT_ATTACHMENT_PROMPT
}

/** 发送前最长边超过此值时缩放 */
export const ATTACHMENT_MAX_EDGE = 4096

/** Base64 后单张上限（约对应原图 6MB） */
export const ATTACHMENT_MAX_BASE64_BYTES = 6 * 1024 * 1024

/** 支持的附件 mime 白名单（与 LLM 端一致） */
export const ATTACHMENT_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'application/pdf',
] as const

/** 按类型取原文件大小上限：图片 10MB / 文本 5MB / PDF 20MB */
export function maxBytesForMime(mimeType: string): number {
  if (mimeType === 'application/pdf') return 20 * 1024 * 1024
  if (mimeType === 'text/plain') return 5 * 1024 * 1024
  return 10 * 1024 * 1024
}

/**
 * 按扩展名推断附件 mime；不支持的类型返回 null。
 * 文本类（代码/配置/标记语言）统一记为 text/plain，真实类型由文件名体现。
 */
export function mimeFromPath(path: string): string | null {
  const ext = path.includes('.') ? path.split('.').pop()!.toLowerCase() : ''
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'pdf') return 'application/pdf'
  const textExts = new Set([
    'txt', 'md', 'markdown', 'csv', 'log', 'json', 'yaml', 'yml', 'xml',
    'html', 'htm', 'dart', 'js', 'ts', 'py', 'java', 'kt', 'c', 'h', 'cpp',
    'cs', 'go', 'rs', 'sh', 'bat', 'ini', 'cfg',
  ])
  return textExts.has(ext) ? 'text/plain' : null
}

/** 剪贴板读取结果：主进程 → 渲染层。 */
export type ClipboardAttachmentItem =
  | {
      kind: 'file' | 'bitmap'
      fileName: string
      mimeType: string
      /** 文件路径；bitmap（截图）为空串，发送落盘时用 dataBase64 写入 */
      localPath: string
      dataBase64: string
      sizeBytes: number
      width?: number
      height?: number
    }
  | { kind: 'unsupported'; fileName: string }
  | { kind: 'too-large'; fileName: string; limitBytes: number }

export type ClipboardAttachmentResult =
  | ClipboardAttachmentItem
  | { kind: 'files'; items: ClipboardAttachmentItem[] }
  | null

/** 落盘请求项：localPath 可读时直接复制，否则按 dataBase64 写入。 */
export interface PersistAttachmentInput {
  id: string
  fileName: string
  mimeType: string
  localPath: string
  dataBase64: string
}

/** 落盘后返回的新路径（按 id 对齐）。 */
export interface PersistedAttachment {
  id: string
  localPath: string
}
