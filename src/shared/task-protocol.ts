import type { SessionStatus } from './session'

/** 持久任务只有内容与身份，没有完成/归档状态。 */
export interface BotTaskRecord {
  id: string
  botId: string
  title: string
  createdAt: number
}

export interface BotTaskSummary extends BotTaskRecord {
  status: SessionStatus
}

/** 一次性结果用于对话卡临时展示，不写入主 Agent 会话。 */
export interface BotResultNotice {
  executionId: string
  botId: string
  content: string
  status: 'completed' | 'failed' | 'cancelled'
}
