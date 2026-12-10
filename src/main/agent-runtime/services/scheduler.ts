import {
  cancelScheduledTask, createScheduledTask, dueScheduledTasks, listScheduledTasks,
  markScheduledFired, type ScheduledTask, type ScheduleTarget,
} from './schedule-store.js'

/**
 * 定时唤醒调度器：内存里只挂最近的一个 setTimeout，触发后重新对齐。
 *
 * 为什么不一次性挂到目标时间：Windows 休眠、系统时间调整都会让长定时漂移，
 * 所以每次最多等一小时，到点重新读盘计算；电源恢复时由宿主调用 `recheck()`。
 */
const MAX_TIMER_DELAY_MS = 60 * 60 * 1000

/** 超过这个时间才算「错过」：启动后几秒内的到点任务按正常触发处理。 */
const MISSED_GRACE_MS = 60 * 1000

export interface SchedulerOptions {
  /** 到点回调：返回文本会写进任务的 result。抛错表示触发失败。 */
  onFire: (task: ScheduledTask) => Promise<string | void>
  /** 启动补算延后时间：等渲染层订阅事件流，避免触发后没人收 */
  startupDelayMs?: number
}

export class Scheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private ticking = false
  private disposed = false
  private initialized = false

  constructor(private readonly options: SchedulerOptions) {}

  initialize(): void {
    if (this.initialized || this.disposed) return
    this.initialized = true
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, this.options.startupDelayMs ?? 4000)
  }

  /** 电源恢复 / 系统时间变化后重新对齐，顺带补发到点任务。 */
  recheck(): void {
    void this.tick()
  }

  async schedule(input: {
    fireAt: string
    target: ScheduleTarget
    message: string
    botId?: string
    missedPolicy: 'fire' | 'skip'
  }): Promise<ScheduledTask> {
    const task = await createScheduledTask(input)
    await this.arm()
    return task
  }

  list(): Promise<ScheduledTask[]> {
    return listScheduledTasks()
  }

  async cancel(id: string): Promise<ScheduledTask | null> {
    const task = await cancelScheduledTask(id)
    if (task) await this.arm()
    return task
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** 挂下一次定时：取最近的未触发任务，最长等一小时。 */
  private async arm(): Promise<void> {
    if (this.disposed) return
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    const now = Date.now()
    const next = (await listScheduledTasks())
      .filter(task => !task.firedAt && !task.cancelledAt)
      .map(task => Date.parse(task.fireAt))
      .filter(at => Number.isFinite(at))
      .sort((a, b) => a - b)[0]
    if (next === undefined) return
    const delay = Math.min(Math.max(0, next - now), MAX_TIMER_DELAY_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, delay)
  }

  private async tick(): Promise<void> {
    if (this.disposed || this.ticking) return
    this.ticking = true
    try {
      const now = Date.now()
      for (const task of await dueScheduledTasks(now)) {
        if (this.disposed) break
        const overdue = now - Date.parse(task.fireAt)
        // 应用没运行、错过太久：按任务自己的策略决定补发还是跳过
        if (overdue > MISSED_GRACE_MS && task.missedPolicy === 'skip') {
          await markScheduledFired(task.id, `已跳过（错过 ${Math.round(overdue / 60_000)} 分钟）`)
          continue
        }
        // 先落盘再执行：宁可漏一次，也不重复产生副作用
        await markScheduledFired(task.id)
        try {
          const result = await this.options.onFire(task)
          await markScheduledFired(task.id, result || '已触发')
        } catch (error) {
          await markScheduledFired(task.id, `触发失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } finally {
      this.ticking = false
      if (!this.disposed) await this.arm()
    }
  }
}
