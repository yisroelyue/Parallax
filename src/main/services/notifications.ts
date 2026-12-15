import { randomUUID } from 'node:crypto'
import type { AgentQuestion, AgentServerMessage } from '../../shared/agent-protocol'
import type { DesktopNotification } from '../../shared/notification'
import { parseEntityKey } from '../../shared/session'
import { IPC } from '../../shared/channels'
import { onAgentEvent, sendToAgent } from './agent-host'
import { listArtifacts, onNewArtifact, openArtifact } from './artifacts'
import { getWindow, setNotificationCount, showSummon } from '../windows/manager'

const visible: DesktopNotification[] = []
const pending: DesktopNotification[] = []
let initialized = false
let summonInputEntity = 'agent'
const answering = new Set<string>()

function sync(): void {
  setNotificationCount(visible.length)
  getWindow('notification')?.webContents.send(IPC.notificationChanged, [...visible])
}

function enqueue(item: Omit<DesktopNotification, 'id' | 'createdAt'>): void {
  const notification = { ...item, id: randomUUID(), createdAt: Date.now() }
  if (visible.length < 3) visible.push(notification)
  else pending.push(notification)
  sync()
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
  if (getWindow('summon')?.isFocused()) dismissQuestions(entityKey)
}

export async function answerNotification(id: string, answers: unknown): Promise<void> {
  const item = visible.find(value => value.id === id)
  if (!item || item.type !== 'question' || !item.questionId || !item.entityKey || !item.questions) return
  if (answering.has(id)) return
  if (!Array.isArray(answers) || answers.length !== item.questions.length ||
    answers.some(row => !Array.isArray(row) || row.some(value => typeof value !== 'string'))) {
    throw new Error('提问答案无效')
  }
  answering.add(id)
  try {
    await sendToAgent({ type: 'user.answer', requestId: randomUUID(), sessionId: item.entityKey,
      payload: { questionId: item.questionId, answers } })
    dismissQuestions(item.entityKey, item.questionId)
  } finally {
    answering.delete(id)
  }
}

export async function cancelNotificationQuestion(id: string): Promise<void> {
  const item = visible.find(value => value.id === id)
  if (!item || item.type !== 'question' || !item.questionId || !item.entityKey) return
  await sendToAgent({ type: 'question.cancel', requestId: randomUUID(), sessionId: item.entityKey,
    payload: { questionId: item.questionId } })
  dismissQuestions(item.entityKey, item.questionId)
}

export async function openNotification(id: string): Promise<void> {
  const item = visible.find(value => value.id === id)
  if (!item) return
  if (item.type === 'artifact' && item.artifactName) {
    await openArtifact(item.artifactName)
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
    if (summon?.isFocused() && (summonInputEntity === event.sessionId || event.sessionId.startsWith('run:'))) return
    if ([...visible, ...pending].some(item => item.questionId === questionId)) return
    enqueue({ type: 'question', title: '需要你的回答', body: questions[0].question,
      entityKey: event.sessionId, questionId, questions })
    return
  }
}

/** 启动时先建立成品目录基线，旧文件不会被误报为新成品。 */
export async function initializeNotifications(): Promise<void> {
  if (initialized) return
  initialized = true
  onAgentEvent(acceptAgentEvent)
  onNewArtifact(item => enqueue({ type: 'artifact', title: '生成新成品', body: item.name, artifactName: item.name }))
  await listArtifacts().catch(() => undefined)
}
