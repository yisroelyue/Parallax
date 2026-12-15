import { entityKey, type SessionEntity } from '../../../shared/session'
import { clearSession, getSessionStatus, setSessionStatus } from '../../storage/session-store'
import { appendSessionLog } from '../session-log'
import { SESSION_CONFIG, sessionIdleMs } from './config'

/**
 * 每个实体一条空闲计时器：最后一条用户消息满 1 小时 → 新建会话。
 * 忙碌 / 等待回答时顺延；没有持久计时，重启后第一条用户消息才重新开始。
 */
export interface SessionCoordinatorOptions {
  /** 中止该实体当前回合、提问与排队 */
  cancelActive(entity: SessionEntity, reason: string): Promise<void>
  /** 清空完成（新会话已创建） */
  onCleared(entity: SessionEntity, sessionId: string): void
}

export class SessionCoordinator {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly epochs = new Map<string, number>()
  private disposed = false

  constructor(private readonly options: SessionCoordinatorOptions) {}

  noteUserMessage(entity: SessionEntity): void {
    if (this.disposed) return
    if (entity.kind === 'bot') return
    const key = entityKey(entity)
    this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1)
    this.arm(entity, sessionIdleMs())
  }

  private arm(entity: SessionEntity, delay: number): void {
    const key = entityKey(entity)
    const current = this.timers.get(key)
    if (current) clearTimeout(current)
    const epoch = this.epochs.get(key) ?? 0
    const timer = setTimeout(() => { void this.fire(entity, epoch) }, delay)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  private stop(entity: SessionEntity): void {
    const key = entityKey(entity)
    const timer = this.timers.get(key)
    if (timer) clearTimeout(timer)
    this.timers.delete(key)
  }

  private async fire(entity: SessionEntity, epoch: number): Promise<void> {
    if (this.disposed) return
    const key = entityKey(entity)
    if ((this.epochs.get(key) ?? 0) !== epoch) return
    this.timers.delete(key)
    if (getSessionStatus(entity) !== 'idle') {
      this.arm(entity, SESSION_CONFIG.idleRecheckMs)
      return
    }
    await this.clearNow(entity, 'idle')
  }

  /** 手动 / 空闲清空：先取消当前工作，再新建一个会话目录。 */
  async clearNow(entity: SessionEntity, reason: 'manual' | 'idle'): Promise<string> {
    const key = entityKey(entity)
    this.stop(entity)
    this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1)
    await this.options.cancelActive(entity, reason === 'manual' ? '用户清空会话' : '会话空闲超时')
    const sessionId = await clearSession(entity, reason)
    setSessionStatus(entity, 'idle')
    await appendSessionLog(entity, {
      kind: 'session',
      message: reason === 'manual' ? '手动清空上下文，开启新会话' : '空闲超时，开启新会话',
      data: { sessionId },
    })
    this.options.onCleared(entity, sessionId)
    return sessionId
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
