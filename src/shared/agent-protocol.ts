/**
 * Agent 协议类型：与 src/main/agent-runtime/protocol.ts 保持一致。
 *
 * 运行时内嵌在主进程里，主进程与渲染进程只交换 JSON，
 * 因此这里保留一份纯类型定义，供两端编译期校验。
 */

export interface AgentQuestionOption {
  label: string
  description?: string
}

export interface AgentQuestion {
  question: string
  header?: string
  type?: 'choice' | 'text'
  options?: AgentQuestionOption[]
  multiSelect?: boolean
}

export interface AgentAttachmentPayload {
  id: string
  fileName: string
  mimeType: string
  /** Base64 数据（不含 data: 前缀） */
  data: string
  width?: number
  height?: number
  extractedText?: string
  extractedInfo?: string
}

/** 性格预设名；文案见 PERSONALITY_PRESETS（注入 system 的「当前性格」段） */
export type AgentPersonality = 'humor' | 'serious' | 'concise'

/** 性格预设文案：主进程 preferences 与 agent runtime 共用这一份，别再各写一遍 */
export const PERSONALITY_PRESETS: Record<AgentPersonality, string> = {
  humor: '风格幽默，可以使用适量网络热词热梗；不刻意讨好，保持自己的性格。',
  serious: '严谨、专业、克制，避免玩梗。',
  concise: '简洁直接，优先给出结论，避免冗余。',
}

export interface AgentLlmPayload {
  url?: string
  apiKey?: string
  model?: string
  platform?: string
  systemPrompt?: string
  usageRules?: string
  personality?: AgentPersonality
}

export type AgentClientMessage =
  | { type: 'hello'; requestId: string; payload: { token?: string; protocolVersion?: number } }
  | {
      type: 'chat.start'
      requestId: string
      /** 实体 key：`agent` / `bot:<id>` */
      sessionId: string
      payload: {
        message: string
        /** 渲染层生成的稳定消息 id，主进程落盘沿用 */
        clientMessageId?: string
        attachments?: AgentAttachmentPayload[]
        mode?: string
        llm?: AgentLlmPayload
      }
    }
  | { type: 'chat.cancel'; requestId: string; sessionId: string }
  | { type: 'session.reset'; requestId: string; sessionId: string }
  | { type: 'session.stats'; requestId: string; sessionId: string }
  | { type: 'tools.list'; requestId: string; sessionId: string }
  | { type: 'agent.compact'; requestId: string; sessionId: string; payload?: { llm?: AgentLlmPayload } }
  | {
      type: 'user.answer'
      requestId: string
      sessionId: string
      payload: { questionId: string; answers: string[][] }
    }
  | {
      type: 'question.cancel'
      requestId: string
      sessionId: string
      payload: { questionId: string }
    }

export interface AgentServerMessage {
  type: string
  requestId?: string
  sessionId?: string
  payload?: Record<string, unknown>
  error?: { code: string; message: string }
}

/** 复用 session.log 传输工具过程快照；正文在日志 message 中。 */
export interface ToolProgressLogData {
  toolProgress: {
    id: string
    name: string
    turn: number
    /** 真实会话目录标识，与外层实体 key 区分。 */
    sessionId: string
  }
}

/**
 * request() 视为结束的事件类型。
 *
 * `hello.ok`、`user.answer.accepted`
 * 是 send 型确认，不用于等待。
 */
export const AGENT_TERMINAL_EVENTS = new Set<string>([
  'agent.done',
  'agent.cancelled',
  'session.stats',
  'tools.list',
  'agent.error',
])
