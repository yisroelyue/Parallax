import { randomUUID } from 'node:crypto'
import type { AgentQuestion, AgentServerMessage } from '../../shared/agent-protocol'
import type { DesktopNotification, NotificationOpenMode } from '../../shared/notification'
import { parseEntityKey } from '../../shared/session'
import { IPC } from '../../shared/channels'
import { onAgentEvent } from './agent-host'
import { listArtifacts, onArtifactDelivered, openArtifact } from './artifacts'
import { getWindow, openNotificationContent, setNotificationCount, showSummon } from '../windows/manager'

const visible: DesktopNotification[] = []
const pending: DesktopNotification[] = []
let initialized = false
let summonInputEntity = 'agent'

function sync(): void {
  setNotificationCount(visible.length)
  getWindow('notification')?.webContents.send(IPC.notificationChanged, [...visible])
}

function enqueue(item: Omit<DesktopNotification, 'id' | 'createdAt'>): string {
  const notification = { ...item, id: randomUUID(), createdAt: Date.now() }
  if (visible.length < 3) visible.push(notification)
  else pending.push(notification)
  sync()
  return notification.id
}

/** 独立主动通知入口，默认打开关联对话，可选择查看正文。 */
export function sendNotification(title: string, body: string, entityKey = 'agent', openMode: NotificationOpenMode = 'conversation'): string {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) {
    throw new Error('通知标题不能为空且不能超过 100 字符')
  }
  if (typeof body !== 'string' || !body.trim() || body.trim().length > 2000) {
    throw new Error('通知正文不能为空且不能超过 2000 字符')
  }
  if (!parseEntityKey(entityKey)) throw new Error('通知关联会话无效')
  if (openMode !== 'content' && openMode !== 'conversation') throw new Error('通知打开方式无效')
  return enqueue({ type: 'message', title: title.trim(), body: body.trim(), entityKey, openMode })
}

export function visibleNotifications(): DesktopNotification[] {
  return [...visible]
}

export function dismissNotification(id: string): void {
  const index = visible.findIndex(item => item.id === id)
  if (index < 0) return
  visible.splice(index, 1)
  if (pending.length) visible.push(pending.shift()!)
  sync()
}

function dismissQuestions(entityKey: string, questionId?: string): void {
  const matches = (item: DesktopNotification) => item.type === 'question' &&
    item.entityKey === entityKey && (!questionId || item.questionId === questionId)
  const oldCount = visible.length + pending.length
  for (let index = visible.length - 1; index >= 0; index--) if (matches(visible[index])) visible.splice(index, 1)
  for (let index = pending.length - 1; index >= 0; index--) if (matches(pending[index])) pending.splice(index, 1)
  if (visible.length + pending.length === oldCount) return
  while (visible.length < 3 && pending.length) visible.push(pending.shift()!)
  sync()
}

/** 仅当输入框正在显示对应会话时，提问通知才是重复入口。 */
export function setNotificationInputContext(entityKey: string): void {
  if (!parseEntityKey(entityKey)) return
  summonInputEntity = entityKey
  if (getWindow('summon')?.isFocused() || getWindow('conversation')?.isFocused()) dismissQuestions(entityKey)
}

export async function openNotification(id: string): Promise<void> {
  const item = visible.find(value => value.id === id)
  if (!item) return
  if (item.type === 'artifact' && item.artifactName) {
    await openArtifact(item.artifactName)
  } else if (item.type === 'message' && item.openMode === 'content') {
    await openNotificationContent(item)
  } else {
    showSummon()
    const entity = item.entityKey ? parseEntityKey(item.entityKey) : null
    if (entity) {
      const target = getWindow('summon')
      const send = () => {
        if (!target || target.isDestroyed()) return
        target.webContents.send(IPC.agentEvent, { type: 'task.open', payload: { entity } })
      }
      if (target?.webContents.isLoading()) target.webContents.once('did-finish-load', send)
      else send()
    }
  }
  dismissNotification(id)
}

function acceptAgentEvent(event: AgentServerMessage): void {
  const payload = event.payload ?? {}
  if (event.type === 'session.changed' && event.sessionId && payload.status !== 'waiting_user') {
    dismissQuestions(event.sessionId)
    return
  }
  if (event.type === 'session.question') {
    const questions = payload.questions as AgentQuestion[] | undefined
    if (!event.sessionId || !Array.isArray(questions) || !questions.length) return
    const questionId = String(payload.questionId ?? '')
    if (!questionId) return
    const summon = getWindow('summon')
    if ((summon?.isFocused() || getWindow('conversation')?.isFocused()) && (summonInputEntity === event.sessionId || event.sessionId.startsWith('run:'))) return
    if ([...visible, ...pending].some(item => item.questionId === questionId)) return
    enqueue({ type: 'question', title: '收到一条提问', body: questions[0].question,
      entityKey: event.sessionId, questionId, questions })
    return
  }
}

/** 只有显式交付成功才触发成品通知。 */
export async function initializeNotifications(): Promise<void> {
  if (initialized) return
  initialized = true
  onAgentEvent(acceptAgentEvent)
  onArtifactDelivered((item, change) => {
    const title = change === 'created' ? '收到新文件' : '成品已更新'
    // 同一次修改可能触发多次写盘/编辑工具调用；同一成品已有通知卡时原地刷新，不重复入队。
    const existing = [...visible, ...pending].find(
      notification => notification.type === 'artifact' && notification.artifactName === item.name,
    )
    if (existing) {
      existing.title = title
      existing.createdAt = Date.now()
      sync()
      return
    }
    enqueue({ type: 'artifact', title, body: item.name, artifactName: item.name })
  })
  await listArtifacts().catch(() => undefined)
}
