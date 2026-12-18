/**
 * 聊天持久化模型：各实体会话目录中的 `conversation.json`。
 *
 * 单对话流 + 原生 JSON：附件/变更/工具步骤直接以数组落盘，
 * 不再使用字符串字段，也不再保留会话 id、标题等列表态信息。
 */

export type ChatRole = 'user' | 'assistant'

/** 消息参与者；system 表示定时任务等应用内部事件来源。 */
export type MessageParticipant = 'user' | 'agent' | `bot:${string}` | 'system'

/** 实际通信方向，与送入模型时的 role 独立。 */
export interface MessageRoute {
  from: MessageParticipant
  to: MessageParticipant
}

/** CLI 直连调用时保存的真实输入，工作目录与正文分别传给 CLI。 */
export interface CliRequestSnapshot {
  cwd: string
  prompt: string
}

/** 新消息写入通信方向；字段可选用于兼容没有 from/to 的旧会话。 */
export interface StoredMessage extends Partial<MessageRoute> {
  role: ChatRole
  content: string
  /** 仅 CLI 用户消息携带；聊天仍显示原文，上下文弹窗使用真实转发内容。 */
  cliRequest?: CliRequestSnapshot
  /** 稳定消息 id：乐观消息合并、通知去重用 */
  id?: string
  /** 会话内回合号：会话第一条用户回合为 1 */
  turn?: number
  /** 消息产生时间（epoch ms），仅用于界面展示 */
  at?: number
  /** user 消息来源：用户自己发送 / 主 Agent 委托 */
  origin?: 'user' | 'agent'
  /** 应用内部通知，不是参与者发言 */
  internalEvent?: boolean
  /** 委托批次 id，用于把 Bot 会话消息与主 Agent 通知对应起来 */
  delegationId?: string
  /** 兼容旧数据；新会话不再写入 */
  botId?: string
  botName?: string
  botRunId?: string
  attachments?: ChatAttachmentMeta[]
  fileChanges?: FileChangePreview[]
  toolEvents?: ToolEvent[]
}

/** conversation.json 的顶层结构。 */
export interface StoredConversation {
  version?: number
  sessionId?: string
  messages: StoredMessage[]
}

export interface ChatAttachmentMeta {
  id: string
  fileName: string
  /** image/png | image/jpeg | image/webp | image/gif | text/plain | application/pdf */
  mimeType: string
  localPath: string
  width?: number
  height?: number
  sizeBytes?: number
}

export interface FileChangePreview {
  path: string
  operation: string
  diff: string
  additions: number
  deletions: number
  truncated?: boolean
}

export interface QuestionPanel {
  questions: AgentQuestionStored[]
  answers: string[][]
  skipped: boolean
}

export interface AgentQuestionStored {
  question: string
  header?: string
  type: string
  options: Array<{ label: string; description?: string }>
  multiSelect: boolean
}

export interface ToolEvent {
  id: string
  name: string
  running: boolean
  error: boolean
  parameters?: unknown
  result?: unknown
  errorMessage?: string
  changes?: FileChangePreview[]
  questionPanels?: QuestionPanel[]
  /** 工具的可读执行过程，仅供展示，不作为工具结果进入模型。 */
  progress?: string
}

/** UI 侧消息：由 StoredMessage 解码得到，或发送时构造。 */
export interface ChatMessage extends Partial<MessageRoute> {
  text: string
  isUser: boolean
  attachments: ChatAttachmentMeta[]
  fileChanges: FileChangePreview[]
  toolEvents: ToolEvent[]
  /** 稳定消息 id（与落盘消息对应） */
  id?: string
  /** 会话内回合号 */
  turn?: number
  /** 消息产生时间（epoch ms），仅用于界面展示 */
  at?: number
  origin?: 'user' | 'agent'
  internalEvent?: boolean
  delegationId?: string
  botId?: string
  botName?: string
  botRunId?: string
  /** 排队等待续发的用户消息（纯 UI 态，不落盘） */
  queued?: boolean
  /** 命令回显等本地消息：不落盘、不进 history */
  local?: boolean
  /** 本地状态提示归属的用户消息，刷新快照后仍留在对应轮次末尾。 */
  localAfterId?: string
  /** 用户主动取消本轮的状态提示（纯 UI 态，不落盘、不是错误） */
  cancelled?: boolean
  /** 待办卡片消息：open=未完成，all=全部 */
  todoMode?: 'open' | 'all'
}

/** 落盘消息 → UI 消息；损坏字段按空数组处理，不阻塞加载。 */
export function decodeStoredMessage(message: StoredMessage): ChatMessage {
  return {
    text: typeof message.content === 'string' ? message.content : '',
    isUser: message.role === 'user',
    from: message.from,
    to: message.to,
    attachments: Array.isArray(message.attachments) ? message.attachments : [],
    fileChanges: Array.isArray(message.fileChanges) ? message.fileChanges : [],
    toolEvents: Array.isArray(message.toolEvents) ? message.toolEvents : [],
    id: message.id,
    turn: typeof message.turn === 'number' ? message.turn : undefined,
    at: typeof message.at === 'number' ? message.at : undefined,
    origin: message.origin,
    internalEvent: message.internalEvent,
    delegationId: message.delegationId,
    botId: message.botId,
    botName: message.botName,
    botRunId: message.botRunId,
  }
}

/** UI 消息 → 落盘消息；空数组字段不写，减小文件体积。 */
export function encodeStoredMessage(message: ChatMessage): StoredMessage {
  const stored: StoredMessage = {
    role: message.isUser ? 'user' : 'assistant',
    content: message.text,
  }
  if (message.id) stored.id = message.id
  if (message.from) stored.from = message.from
  if (message.to) stored.to = message.to
  if (typeof message.turn === 'number') stored.turn = message.turn
  if (typeof message.at === 'number') stored.at = message.at
  if (message.origin) stored.origin = message.origin
  if (message.internalEvent) stored.internalEvent = true
  if (message.delegationId) stored.delegationId = message.delegationId
  if (message.botId) stored.botId = message.botId
  if (message.botName) stored.botName = message.botName
  if (message.botRunId) stored.botRunId = message.botRunId
  if (message.attachments.length) stored.attachments = message.attachments
  if (message.fileChanges.length) stored.fileChanges = message.fileChanges
  if (message.toolEvents.length) stored.toolEvents = message.toolEvents
  return stored
}
