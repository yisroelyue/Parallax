import type { ToolRegistry } from './types.js'
import type { Scheduler } from '../services/scheduler.js'
import type { ScheduleTarget } from '../services/schedule-store.js'

/** 定时任务上限：30 天，避免误写超长时间把调度器挂死。 */
const MAX_DELAY_MINUTES = 30 * 24 * 60
const MAX_MESSAGE_CHARS = 2000

const TARGETS: ScheduleTarget[] = ['agent', 'user', 'bot']

/** 解析触发时间：delayMinutes 优先，其次 ISO 时间或 `HH:mm`（已过则顺延到明天）。 */
function parseFireAt(args: Record<string, unknown>): Date {
  const delay = Number(args.delayMinutes)
  if (Number.isFinite(delay) && delay > 0) return new Date(Date.now() + delay * 60_000)
  const at = String(args.at ?? '').trim()
  if (!at) throw new Error('必须提供 delayMinutes 或 at')
  const clock = /^(\d{1,2}):(\d{2})$/.exec(at)
  if (clock) {
    const now = new Date()
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(clock[1]), Number(clock[2]), 0, 0)
    if (date.getTime() <= now.getTime()) date.setDate(date.getDate() + 1)
    return date
  }
  const parsed = new Date(at)
  if (!Number.isNaN(parsed.getTime())) return parsed
  throw new Error(`无法解析时间：${at}（支持 ISO 时间或 HH:mm）`)
}

/**
 * 定时唤醒工具：主 Agent 专用。
 *
 * 「半小时后提醒我」这类请求走 schedule_wake；到点后按 target 决定谁来处理。
 * 应用没在运行就不会触发，只能在下次启动时按 missedPolicy 补算。
 */
export function registerScheduleTools(registry: ToolRegistry, scheduler: Scheduler): void {
  registry.register({
    name: 'schedule_wake',
    lazy: true,
    summary: '创建定时提醒或定时任务',
    description: '设定定时提醒或定时任务：到点后唤醒你处理。应用没运行时不会触发（下次启动按 missedPolicy 补算或跳过）。',
    parameters: { type: 'object', properties: {
      delayMinutes: { type: 'number', description: '多少分钟后触发，例如 30' },
      at: { type: 'string', description: '绝对时间：ISO 字符串或 HH:mm（已过则顺延到明天）；与 delayMinutes 二选一' },
      message: { type: 'string', description: '到点要提醒/执行的内容' },
      target: { type: 'string', enum: TARGETS, description: 'agent（默认，唤醒你判断）/ user（直接转达用户）/ bot（启动 Bot 任务）' },
      botId: { type: 'string', description: 'target = bot 时必填' },
      missedPolicy: { type: 'string', enum: ['fire', 'skip'], description: '错过触发时间时：fire 补发（默认）/ skip 跳过' },
    }, required: ['message'] },
    execute: async args => {
      const when = parseFireAt(args)
      const now = Date.now()
      if (when.getTime() <= now + 5_000) throw new Error('触发时间必须晚于当前时间')
      if (when.getTime() - now > MAX_DELAY_MINUTES * 60_000) {
        throw new Error(`定时最长 ${MAX_DELAY_MINUTES / 24 / 60} 天`)
      }
      const message = String(args.message ?? '').trim()
      if (!message) throw new Error('提醒内容不能为空')
      if (message.length > MAX_MESSAGE_CHARS) throw new Error(`提醒内容不能超过 ${MAX_MESSAGE_CHARS} 字`)
      const target = String(args.target ?? 'agent') as ScheduleTarget
      if (!TARGETS.includes(target)) throw new Error(`未知的 target：${target}`)
      const botId = String(args.botId ?? '').trim()
      if (target === 'bot' && !botId) throw new Error('target = bot 时必须提供 botId')
      const task = await scheduler.schedule({
        fireAt: when.toISOString(),
        target,
        message,
        ...(botId ? { botId } : {}),
        missedPolicy: String(args.missedPolicy ?? 'fire') === 'skip' ? 'skip' : 'fire',
      })
      // 同时返回本地可读时间：模型直接转述 ISO 时容易把时区算错
      return {
        id: task.id,
        fireAt: task.fireAt,
        fireAtLocal: new Date(task.fireAt).toLocaleString('zh-CN', { hour12: false }),
        target: task.target,
        message: task.message,
      }
    },
  })
  registry.register({
    name: 'list_scheduled',
    lazy: true,
    summary: '列出定时任务与触发结果',
    description: '列出定时任务（含已触发、已取消、触发结果），用于确认或排查。',
    parameters: { type: 'object', properties: {
      limit: { type: 'number', description: '返回条数，默认 20，最多 50' },
    }, required: [] },
    execute: async args => {
      const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)))
      return (await scheduler.list()).slice(0, limit).map(task => ({
        id: task.id, fireAt: task.fireAt, target: task.target, message: task.message.slice(0, 200),
        ...(task.botId ? { botId: task.botId } : {}),
        missedPolicy: task.missedPolicy,
        state: task.cancelledAt ? 'cancelled' : task.firedAt ? 'fired' : 'pending',
        ...(task.firedAt ? { firedAt: task.firedAt } : {}),
        ...(task.result ? { result: task.result } : {}),
      }))
    },
  })
  registry.register({
    name: 'cancel_scheduled',
    lazy: true,
    summary: '取消尚未触发的定时任务',
    description: '取消一个尚未触发的定时任务。',
    parameters: { type: 'object', properties: {
      id: { type: 'string', description: 'schedule_wake 返回的任务 id' },
    }, required: ['id'] },
    execute: async args => {
      const task = await scheduler.cancel(String(args.id ?? ''))
      if (!task) throw new Error('没有可取消的定时任务（id 不存在，或已触发/已取消）')
      return { id: task.id, cancelled: true }
    },
  })
}
