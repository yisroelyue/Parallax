import type { AgentQuestion } from './agent-protocol'

/** 桌面通知只保存展示与交互所需的信息。 */
export interface DesktopNotification {
  id: string
  type: 'artifact' | 'question'
  title: string
  body: string
  createdAt: number
  /** 对话实体 key，成品通知为空。 */
  entityKey?: string
  questionId?: string
  questions?: AgentQuestion[]
  /** 成品根目录下的文件名。 */
  artifactName?: string
}
