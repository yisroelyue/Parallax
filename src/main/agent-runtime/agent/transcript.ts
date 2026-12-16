import type { ChatAttachmentMeta, FileChangePreview, MessageRoute, StoredMessage, ToolEvent } from '../../../shared/chat'
import type { SessionMessage } from './session'
import { isImageToolOutput } from '../tools/types.js'

export function serializeToolResult(value: unknown): string {
  if (isImageToolOutput(value)) return value.text
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

/**
 * 会话原文 ↔ runtime 上下文的唯一转换点。
 * 附件保留引用，工具步骤恢复为配对的调用和结果。
 */
export function storedMessagesToSessionMessages(messages: StoredMessage[]): SessionMessage[] {
  return messages.flatMap((item): SessionMessage[] => {
    let content = typeof item.content === 'string' ? item.content : ''
    if (item.role === 'user' && item.attachments?.length) {
      const refs = item.attachments
        .map((attachment) =>
          attachment.mimeType.startsWith('image/')
            ? `[图片: ${attachment.fileName}]`
            : `[附件: ${attachment.fileName}]`,
        )
        .join('\n')
      content = content ? `${content}\n${refs}` : refs
    }
    // 取消时仅有过程快照的未完成调用不参与回放。
    const calls = item.role === 'assistant' && Array.isArray(item.toolEvents)
      ? item.toolEvents.filter(event => event?.id && event.name && !event.running &&
          (event.error || event.result !== undefined || !event.progress))
      : []
    if (!calls.length && item.role === 'assistant' && item.fileChanges?.length) {
      const summary = item.fileChanges
        .map((change) => `[file change] ${change.operation}: ${change.path} (+${change.additions}/-${change.deletions})`)
        .join('\n')
      content = content ? `${content}\n\n${summary}` : summary
    }
    const message: SessionMessage = {
      role: item.role,
      content,
      ...(typeof item.turn === 'number' ? { turn: item.turn } : {}),
      ...(typeof item.at === 'number' ? { at: item.at } : {}),
      ...(item.internalEvent ? { internalEvent: true } : {}),
    }
    if (!calls.length) return [message]
    message.tool_calls = calls.map(event => ({
      id: event.id, type: 'function',
      function: { name: event.name, arguments: JSON.stringify(event.parameters ?? {}) },
    }))
    return [message, ...calls.map(event => ({
      role: 'tool', tool_call_id: event.id, turn: item.turn, at: item.at,
      content: event.error ? `Error: ${event.errorMessage ?? '工具执行失败'}` : serializeToolResult(event.result),
    }))]
  })
}

export interface UserMessageInput extends MessageRoute {
  id: string
  text: string
  turn: number
  attachments: ChatAttachmentMeta[]
  origin?: 'user' | 'agent'
  internalEvent?: boolean
  delegationId?: string
}

export function userStoredMessage(input: UserMessageInput): StoredMessage {
  return {
    id: input.id,
    role: 'user',
    from: input.from,
    to: input.to,
    content: input.text,
    turn: input.turn,
    at: Date.now(),
    ...(input.attachments.length ? { attachments: input.attachments } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.internalEvent ? { internalEvent: true } : {}),
    ...(input.delegationId ? { delegationId: input.delegationId } : {}),
  }
}

export interface AssistantStepInput extends MessageRoute {
  id: string
  text: string
  turn: number
  toolEvents: ToolEvent[]
  fileChanges: FileChangePreview[]
  delegationId?: string
}

export function assistantStoredMessage(input: AssistantStepInput): StoredMessage {
  return {
    id: input.id,
    role: 'assistant',
    from: input.from,
    to: input.to,
    content: input.text,
    turn: input.turn,
    at: Date.now(),
    ...(input.toolEvents.length ? { toolEvents: input.toolEvents } : {}),
    ...(input.fileChanges.length ? { fileChanges: input.fileChanges } : {}),
    ...(input.delegationId ? { delegationId: input.delegationId } : {}),
  }
}
