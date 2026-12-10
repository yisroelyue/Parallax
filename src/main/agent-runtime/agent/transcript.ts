import type { ChatAttachmentMeta, FileChangePreview, MessageRoute, StoredMessage, ToolEvent } from '../../../shared/chat'
import type { SessionMessage } from './session'

/**
 * 会话原文 ↔ runtime 上下文的唯一转换点。
 * 原文里保留附件/工具事件等 UI 字段；送进 LLM 时降级为可读文本。
 */
export function storedMessagesToSessionMessages(messages: StoredMessage[]): SessionMessage[] {
  return messages.map((item) => {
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
    if (item.role === 'assistant' && item.fileChanges?.length) {
      const summary = item.fileChanges
        .map((change) => `[file change] ${change.operation}: ${change.path} (+${change.additions}/-${change.deletions})`)
        .join('\n')
      content = content ? `${content}\n\n${summary}` : summary
    }
    return {
      role: item.role,
      content,
      ...(typeof item.turn === 'number' ? { turn: item.turn } : {}),
      ...(typeof item.at === 'number' ? { at: item.at } : {}),
      ...(item.internalEvent ? { internalEvent: true } : {}),
    }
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
