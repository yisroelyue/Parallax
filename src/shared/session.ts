/** 会话实体与实体级快照：主进程 / 渲染进程共用。 */
import type { StoredMessage } from './chat'
import type { AgentQuestion } from './agent-protocol'

/** 主会话、Bot 模板入口、具体持久任务或一次性执行。 */
export type SessionEntity =
  | { kind: 'agent' }
  | { kind: 'bot'; id: string; conversation?: true; taskId?: string; executionId?: string }

export type SessionStatus = 'idle' | 'running' | 'waiting_user'

/** 会话日志种类；logs.jsonl 一行一条。 */
export type SessionLogKind =
  | 'session'
  | 'tool'
  | 'file'
  | 'memory'
  | 'error'
  | 'question'
  | 'answer'
  | 'notice'
  | 'llm'

export interface SessionLogEntry {
  /** 单个会话内从 1 严格递增 */
  seq: number
  at: string
  kind: SessionLogKind
  level?: 'info' | 'warn' | 'error'
  message: string
  data?: unknown
}

/** 当前会话快照：没有会话时 sessionId 为 null、messages 为空。 */
export interface EntitySessionSnapshot {
  entity: SessionEntity
  sessionId: string | null
  messages: StoredMessage[]
  status: SessionStatus
  /** 当前挂起的提问（切换会话/重载后仍能恢复提问卡） */
  pendingQuestion?: { questionId: string; questions: AgentQuestion[] }
}

/** 联系人面板用的轻量摘要。 */
export interface SessionSummary {
  entity: SessionEntity
  status: SessionStatus
  sessionId: string | null
  lastMessagePreview?: string
  lastMessageAt?: number
}

/** 主 Agent 的历史会话，点击后可恢复原目录继续聊天。 */
export interface AgentSessionHistoryItem {
  sessionId: string
  title: string
  startedAt: string
  updatedAt: number
  messageCount: number
  current: boolean
}

/** 清空会话后主进程推给渲染层的新会话信息。 */
export interface SessionClearedEvent {
  entity: SessionEntity
  sessionId: string | null
}

/** 实体 key：协议 sessionId 与内存 Map 的键。 */
export function entityKey(entity: SessionEntity): string {
  if (entity.kind === 'bot' && entity.conversation) return `conversation:${entity.id}`
  if (entity.kind === 'bot' && entity.taskId) return `task:${entity.id}:${entity.taskId}`
  if (entity.kind === 'bot' && entity.executionId) return `run:${entity.id}:${entity.executionId}`
  return entity.kind === 'agent' ? 'agent' : `${entity.kind}:${entity.id}`
}

/** 实体目录名；具体根目录由主进程路径模块按作用域决定。 */
export function entityDirName(entity: SessionEntity): string {
  if (entity.kind === 'bot' && entity.taskId) return entity.taskId
  if (entity.kind === 'bot' && entity.executionId) return entity.executionId
  return entity.kind === 'agent' ? 'agent' : `${entity.kind}-${entity.id}`
}

/** Bot id 的合法字符：与 Bot 目录协议一致。 */
export function isValidEntityId(id: string): boolean {
  return /^[a-z][a-z0-9-]{0,31}$/.test(id)
}

/** 解析实体 key；非法返回 null。 */
export function parseEntityKey(key: string): SessionEntity | null {
  if (key === 'agent') return { kind: 'agent' }
  const scoped = /^(task|run):([a-z][a-z0-9-]{0,31}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(key)
  if (scoped) return { kind: 'bot', id: scoped[2], ...(scoped[1] === 'task' ? { taskId: scoped[3] } : { executionId: scoped[3] }) }
  const index = key.indexOf(':')
  if (index <= 0) return null
  const kind = key.slice(0, index)
  const id = key.slice(index + 1)
  if (!isValidEntityId(id)) return null
  if (kind === 'conversation') return { kind: 'bot', id, conversation: true }
  if (kind === 'bot') return { kind, id }
  return null
}
