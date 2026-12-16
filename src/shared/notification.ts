import type { AgentQuestion } from './agent-protocol'

/** 主动通知点击后查看正文或继续对话。 */
export type NotificationOpenMode = 'content' | 'conversation'

/** 桌面通知只保存展示与交互所需的信息。 */
export interface DesktopNotification {
  id: string
  type: 'artifact' | 'question' | 'message'
  title: string
  body: string
  openMode?: NotificationOpenMode
  createdAt: number
  /** 对话实体 key，成品通知为空。 */
  entityKey?: string
  questionId?: string
  questions?: AgentQuestion[]
  /** 成品根目录下的文件名。 */
  artifactName?: string
}
