import { randomUUID } from 'node:crypto'
import { PARALLAX_PATHS } from '../../storage/paths.js'
import { readJson, writeJson } from '../../storage/json-store.js'

/**
 * 定时任务的唯一落盘入口：`~/.parallax/schedule/schedule.json`。
 *
 * 语义：
 * - 触发前先写 `firedAt` 再做副作用——宁可漏一次，也不重复执行；
 * - `cancelledAt` 只做软删除，列表仍可看到「已取消」；
 * - `missedPolicy` 决定应用关着时错过的那次补发还是跳过。
 */
export type ScheduleTarget = 'agent' | 'user' | 'bot'

export interface ScheduledTask {
  id: string
  /** 绝对触发时间（ISO） */
  fireAt: string
  /** 触发后交给谁：主 Agent 处理 / 直接提醒用户 / 启动一个 Bot 任务 */
  target: ScheduleTarget
  /** 提醒正文或 Bot 任务内容 */
  message: string
  /** target = 'bot' 时必填 */
  botId?: string
  /** 应用没运行、错过触发时间时的策略 */
  missedPolicy: 'fire' | 'skip'
  createdAt: string
  firedAt?: string
  cancelledAt?: string
  /** 触发结果或失败原因，list 工具展示用 */
  result?: string
}

interface ScheduleState { tasks: ScheduledTask[] }

let queue: Promise<unknown> = Promise.resolve()

function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work)
  queue = next.then(() => undefined, () => undefined)
  return next
}

async function readState(): Promise<ScheduleState> {
  const value = await readJson<ScheduleState>(PARALLAX_PATHS.scheduleFile)
  return value && Array.isArray(value.tasks) ? value : { tasks: [] }
}

export async function listScheduledTasks(): Promise<ScheduledTask[]> {
  const state = await readState()
  return [...state.tasks].sort((a, b) => a.fireAt.localeCompare(b.fireAt))
}

export function createScheduledTask(input: {
  fireAt: string
  target: ScheduleTarget
  message: string
  botId?: string
  missedPolicy: 'fire' | 'skip'
}): Promise<ScheduledTask> {
  return serial(async () => {
    const state = await readState()
    const task: ScheduledTask = {
      id: randomUUID(),
      fireAt: input.fireAt,
      target: input.target,
      message: input.message,
      ...(input.botId ? { botId: input.botId } : {}),
      missedPolicy: input.missedPolicy,
      createdAt: new Date().toISOString(),
    }
    state.tasks.push(task)
    await writeJson(PARALLAX_PATHS.scheduleFile, state)
    return task
  })
}

/** 软取消：保留记录，便于事后解释「为什么没提醒」。 */
export function cancelScheduledTask(id: string): Promise<ScheduledTask | null> {
  return serial(async () => {
    const state = await readState()
    const task = state.tasks.find(item => item.id === id)
    if (!task || task.firedAt || task.cancelledAt) return null
    task.cancelledAt = new Date().toISOString()
    await writeJson(PARALLAX_PATHS.scheduleFile, state)
    return { ...task }
  })
}

/** 标记已触发；重复调用只补写 result，不改首次触发时间。 */
export function markScheduledFired(id: string, result?: string): Promise<void> {
  return serial(async () => {
    const state = await readState()
    const task = state.tasks.find(item => item.id === id)
    if (!task) return
    task.firedAt ??= new Date().toISOString()
    if (result !== undefined) task.result = result
    await writeJson(PARALLAX_PATHS.scheduleFile, state)
  })
}

/** 到点且未触发、未取消的任务。 */
export async function dueScheduledTasks(now = Date.now()): Promise<ScheduledTask[]> {
  const state = await readState()
  return state.tasks
    .filter(task => !task.firedAt && !task.cancelledAt)
    .filter(task => {
      const at = Date.parse(task.fireAt)
      return Number.isFinite(at) && at <= now
    })
    .sort((a, b) => a.fireAt.localeCompare(b.fireAt))
}
