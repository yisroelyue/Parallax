import { randomUUID } from 'node:crypto'
import type { BotManager } from '../bot/manager.js'
import { findBotModule } from '../services/bot-service.js'
import { loadSessionMessages, getSessionStatus, activeSessionId, botTaskEntity, listBotTasks } from '../../storage/session-store.js'
import type { ToolRegistry } from './types.js'

/** 主 Agent 的 Bot 委托入口；结果写进 Bot 自己的会话，主对话只收一条通知。 */
export function registerBotTools(registry: ToolRegistry, bots: BotManager): void {
  registry.register({
    name: 'delegate_to_bot',
    description: '委托专业 Bot 异步执行，立即返回 delegationId。持续性 Bot 创建或继续 taskId，完成后通知主 Agent，可用 read_task 查看；一次性 Bot 结果只在用户消息卡展示，不回传结果或唤醒主 Agent。wakeAgent 对持续任务生效：用户回合默认 true，自动回合默认 false。',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        task: { type: 'string' },
        context: { type: 'string' },
        taskId: { type: 'string', description: '继续已有任务时填写；省略则创建新任务。一次性 Bot 不使用。' },
        wakeAgent: { type: 'boolean', description: '任务结束（成功、失败或取消）后是否唤醒 Agent；用户回合默认 true，自动回合默认 false。' },
      },
      required: ['botId', 'task'],
    },
    execute: async (args, context) => {
      if (args.wakeAgent !== undefined && typeof args.wakeAgent !== 'boolean') throw new Error('wakeAgent 必须是布尔值')
      if (args.taskId !== undefined && (typeof args.taskId !== 'string' || !args.taskId.trim())) throw new Error('taskId 必须是非空字符串')
      const wakeAgent = args.wakeAgent as boolean | undefined ?? !context.automaticTurn
      const task = String(args.task ?? '').trim()
      const background = String(args.context ?? '').trim()
      const module = await findBotModule(String(args.botId ?? ''))
      if (!module) throw new Error(`找不到 Bot：${String(args.botId ?? '')}`)
      const delegationId = randomUUID()
      const result = await bots.send(
        module.definition.id,
        background ? `${task}\n\n背景：${background}` : task,
        'agent',
        {
          taskId: typeof args.taskId === 'string' ? args.taskId : undefined,
          delegationId,
          wakeAgent,
          wakeSignal: context.wakeSignal ?? context.signal,
          agentSessionId: activeSessionId({ kind: 'agent' }) ?? undefined,
        },
      )
      return {
        botId: module.definition.id,
        botName: module.definition.name,
        delegationId,
        taskId: result.entity.kind === 'bot' ? result.entity.taskId : undefined,
        taskType: module.definition.taskType,
        status: 'queued',
        wakeAgent: module.definition.taskType === 'persistent' && wakeAgent,
      }
    },
  })

  registry.register({
    name: 'notify_agent',
    description: '执行中向主 Agent 汇报进展或请求指示。默认只保存通知，确需 Agent 处理时设置 wakeAgent: true。两次至少间隔 10 秒，每次执行最多 8 次；被节流时返回原因。',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '要告诉主 Agent 的进展、发现或问题' },
        wakeAgent: { type: 'boolean', description: '是否请求唤醒 Agent，默认 false。' },
      },
      required: ['message'],
    },
    botOnly: true,
    execute: async (args, context) => {
      if (!context.entity || context.entity.kind !== 'bot') throw new Error('只有 Bot 会话可以主动上报')
      if (args.wakeAgent !== undefined && typeof args.wakeAgent !== 'boolean') throw new Error('wakeAgent 必须是布尔值')
      return bots.notifyProgress(context.entity, String(args.message ?? ''), args.wakeAgent === true)
    },
  })

  registry.register({
    name: 'list_tasks', lazy: true, summary: '列出可继续的持久任务',
    description: '列出可见 Bot 的持久任务，使用 taskId 继续任务或读取详情。',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      const tasks = await listBotTasks()
      const result = []
      for (const task of tasks) {
        const module = await findBotModule(task.botId)
        if (module?.definition.agentVisible) result.push(task)
      }
      return result
    },
  })

  registry.register({
    name: 'read_task',
    lazy: true,
    summary: '读取持久任务的消息与执行状态',
    description: '按 botId 与 taskId 读取持久任务的最近消息完整正文与执行状态，只读不触发执行。',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        taskId: { type: 'string' },
        limit: { type: 'number', description: '返回最近条数，默认 20，最多 50' },
      },
      required: ['botId', 'taskId'],
    },
    execute: async (args) => {
      const module = await findBotModule(String(args.botId ?? ''))
      if (!module) throw new Error(`找不到 Bot：${String(args.botId ?? '')}`)
      const entity = await botTaskEntity(String(args.taskId ?? ''), module.definition.id)
      const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)))
      const messages = await loadSessionMessages(entity)
      return {
        botId: module.definition.id,
        botName: module.definition.name,
        status: getSessionStatus(entity),
        taskId: entity.kind === 'bot' ? entity.taskId : undefined,
        messages: messages.slice(-limit).map((item) => ({
          role: item.role,
          from: item.from,
          to: item.to,
          delegationId: item.delegationId,
          content: item.content,
          turn: item.turn,
          origin: item.origin,
          internalEvent: item.internalEvent,
          at: item.at,
        })),
      }
    },
  })
}
