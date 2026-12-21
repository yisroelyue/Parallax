/**
 * 输入框附件状态：Flutter `ChatAttachmentController` 的移植。
 * 只读状态经 state 暴露；添加/删除/发送取值由这里处理，UI 只渲染。
 *
 * - 数量上限 4、按类型大小上限、内容 sha256 去重；
 * - 图片解码尺寸并生成 320 宽缩略图（data URL），非图片直接就绪；
 * - 发送 payload 的 Base64 仅在发送链路生成，绝不写入会话 JSON；
 * - 图片 Base64 超过 6MB 时按长边 4096 缩放，仍超则转 JPEG。
 */

import { reactive } from 'vue'
import type { AgentAttachmentPayload } from '@shared/agent-protocol'
import type { ChatAttachmentMeta } from '@shared/chat'
import {
  ATTACHMENT_MAX_BASE64_BYTES,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_EDGE,
  maxBytesForMime,
  type ClipboardAttachmentResult,
} from '@shared/attachments'

export type AttachmentStatus = 'loading' | 'ready' | 'error'

export interface PendingAttachment {
  id: string
  fileName: string
  mimeType: string
  localPath: string
  /** 原始内容（发送时按需缩放后编码） */
  dataBase64: string
  sizeBytes: number
  width?: number
  height?: number
  status: AttachmentStatus
  /** 图片缩略图（data URL）；非图片为空 */
  previewUrl?: string
}

/** 发送时转交 chat store 的成品：元数据进消息与落盘，payload 发给 runtime。 */
export interface ReadyAttachment {
  meta: ChatAttachmentMeta
  payload: AgentAttachmentPayload
}

interface AttachmentState {
  items: PendingAttachment[]
  /** 短暂提示（数量/大小/重复），3 秒后自动消失 */
  error: string | null
}

/** 每个窗口内按会话创建独立附件草稿。 */
export function createAttachmentStore() {
  const state = reactive<AttachmentState>({ items: [], error: null })

  /** id → sha256（内容去重，防止重复粘贴同一张图） */
  const hashes = new Map<string, string>()
  let errorTimer: ReturnType<typeof setTimeout> | null = null

  function showHint(text: string): void {
    state.error = text
    if (errorTimer) clearTimeout(errorTimer)
    errorTimer = setTimeout(() => {
      state.error = null
      errorTimer = null
    }, 3000)
  }

  function newId(): string {
    return `att-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
  }

  function base64Bytes(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }

  async function digestKey(base64: string): Promise<string> {
    try {
      const buffer = await crypto.subtle.digest('SHA-256', base64Bytes(base64))
      return Array.from(new Uint8Array(buffer))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
    } catch {
      // 无 SubtleCrypto 时退化为长度 + 前缀（仍能挡住绝大多数重复粘贴）
      return `${base64.length}:${base64.slice(0, 64)}`
    }
  }

  /** 图片解码：补尺寸并生成 320 宽缩略图 data URL。 */
  async function decodeImage(item: PendingAttachment): Promise<void> {
    const blob = new Blob([base64Bytes(item.dataBase64)], { type: item.mimeType })
    const bitmap = await createImageBitmap(blob)
    item.width = bitmap.width
    item.height = bitmap.height
    const scale = Math.min(1, 320 / bitmap.width)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (context) {
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      item.previewUrl = canvas.toDataURL('image/png')
    }
    bitmap.close()
  }

  /** 添加剪贴板/热键读到的附件；失败给出提示并返回 false。 */
  async function add(read: ClipboardAttachmentResult): Promise<boolean> {
    if (!read) return false
    if (read.kind === 'files') {
      let added = false
      for (const item of read.items) added = (await add(item)) || added
      return added
    }
    if (read.kind === 'unsupported') {
      showHint(`「${read.fileName}」暂不支持作为附件发送（当前支持图片、文本、PDF）`)
      return false
    }
    if (read.kind === 'too-large') {
      showHint(`「${read.fileName}」超过 ${Math.round(read.limitBytes / (1024 * 1024))} MB，无法添加`)
      return false
    }
    if (state.items.length >= ATTACHMENT_MAX_COUNT) {
      showHint(`最多添加 ${ATTACHMENT_MAX_COUNT} 个附件`)
      return false
    }
    const limit = maxBytesForMime(read.mimeType)
    if (read.sizeBytes > limit) {
      showHint(`「${read.fileName}」超过 ${Math.round(limit / (1024 * 1024))} MB，无法添加`)
      return false
    }
    const key = await digestKey(read.dataBase64)
    if ([...hashes.values()].includes(key)) {
      showHint('该文件已在附件中')
      return false
    }

    // 先转成响应式对象再入列：reactive 数组里的元素是代理，
    // 直接用原始对象修改属性不会触发更新（会永远停在 loading）
    const item = reactive<PendingAttachment>({
      id: newId(),
      fileName: read.fileName,
      mimeType: read.mimeType,
      localPath: read.localPath,
      dataBase64: read.dataBase64,
      sizeBytes: read.sizeBytes,
      width: read.width,
      height: read.height,
      status: 'loading',
    })
    state.items.push(item)
    hashes.set(item.id, key)

    if (!item.mimeType.startsWith('image/')) {
      item.status = 'ready'
      return true
    }
    try {
      await decodeImage(item)
      // 解码期间可能已被删除
      if (state.items.includes(item)) item.status = 'ready'
    } catch {
      if (state.items.includes(item)) item.status = 'error'
    }
    return true
  }

  function remove(item: PendingAttachment): void {
    const index = state.items.indexOf(item)
    if (index >= 0) state.items.splice(index, 1)
    hashes.delete(item.id)
  }

  /** 清空全部附件（/clear、/new、切换会话时）。 */
  function clear(): void {
    if (!state.items.length && !state.error) return
    state.items = []
    hashes.clear()
    state.error = null
    if (errorTimer) {
      clearTimeout(errorTimer)
      errorTimer = null
    }
  }

  /**
   * 生成发送 payload：图片超过 6MB Base64 时缩放重编码，其余原样透传。
   * 解不开的图片原样发送，交给模型端给出明确错误。
   */
  async function encodePayload(item: PendingAttachment): Promise<AgentAttachmentPayload> {
    const base = {
      id: item.id,
      fileName: item.fileName,
      mimeType: item.mimeType,
      width: item.width,
      height: item.height,
    }
    if (
      !item.mimeType.startsWith('image/') ||
      item.dataBase64.length <= ATTACHMENT_MAX_BASE64_BYTES
    ) {
      return { ...base, data: item.dataBase64 }
    }
    try {
      const blob = new Blob([base64Bytes(item.dataBase64)], { type: item.mimeType })
      const bitmap = await createImageBitmap(blob)
      const scale = Math.min(
        1,
        ATTACHMENT_MAX_EDGE / Math.max(bitmap.width, bitmap.height),
      )
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('canvas unavailable')
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      let url = canvas.toDataURL('image/png')
      let mimeType = 'image/png'
      if (url.length - url.indexOf(',') - 1 > ATTACHMENT_MAX_BASE64_BYTES) {
        url = canvas.toDataURL('image/jpeg', 0.92)
        mimeType = 'image/jpeg'
      }
      return {
        ...base,
        mimeType,
        width: canvas.width,
        height: canvas.height,
        data: url.slice(url.indexOf(',') + 1),
      }
    } catch {
      return { ...base, data: item.dataBase64 }
    }
  }

  /** 取走全部就绪附件；未就绪的留在列表里。 */
  async function takeReady(stillActive: () => boolean = () => true): Promise<ReadyAttachment[]> {
    const ready = state.items.filter((item) => item.status === 'ready')
    const result: ReadyAttachment[] = []
    for (const item of ready) {
      const payload = await encodePayload(item)
      result.push({
        meta: {
          id: item.id,
          fileName: item.fileName,
          mimeType: payload.mimeType,
          localPath: item.localPath,
          width: payload.width,
          height: payload.height,
          sizeBytes: item.sizeBytes,
        },
        payload,
      })
    }
    if (!stillActive()) return []
    for (const item of ready) remove(item)
    return result
  }

  return {
    state,
    add,
    remove,
    clear,
    showHint,
    takeReady,
  }
}
