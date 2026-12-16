import { randomUUID } from 'node:crypto'
import type { BotManager } from '../bot/manager.js'
import { findBotModule } from '../services/bot-service.js'
import { loadSessionMessages, getSessionStatus, activeSessionId, botTaskEntity, listBotTasks } from '../../storage/session-store.js'
import type { ToolRegistry } from './types.js'

/** 只识别句首的直接指令，避免从历史、引用或任务正文中提取授权。 */
function explicitlyRequested(message: string, target: string): boolean {
  const command = message.match(/^(?:请(?:你)?|麻烦你?|帮我)?\s*(?:[@＠]|(?:让|叫|使用|调用|委托给?|交给|派给|转给|安排|请)\s*[@＠]?)\s*/u)
  if (!command || !target || /(?:不要委托|不用委托|别让|禁止委托|取消委托|无需委托)/u.test(message)) return false
  let rest = message.slice(command[0].length)
  while (!rest.toLowerCase().startsWith(target.toLowerCase())) {
    const previous = rest.match(/^[^\s,，、@＠]+[\s,，、]+[@＠]\s*/u)
    if (!previous) return false
    rest = rest.slice(previous[0].length)
  }
  const body = rest.slice(target.length)
  return !/^[a-zA-Z0-9_-]/.test(body) && !/^[\s:：，,]*(?:$|不要|不用|别|禁止|取消|无需|是什么|是谁|能否|可以吗)/u.test(body)
}

/** 主 Agent 的 Bot 委托入口；结果写进 Bot 自己的会话，主对话只收一条通知。 */
export function registerBotTools(registry: ToolRegistry, bots: BotManager): void {
  registry.register({
    name: 'delegate_to_bot',
    userTurnOnly: true,
    description: '仅按本轮用户明确委托的名称或 id 异步派发任务。禁止自行选择 Bot。',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        task: { type: 'string' },
        context: { type: 'string' },
        taskId: { type: 'string', description: '继续已有任务时填写；省略则创建新任务。无状态、会话型 Bot 禁填。' },
        wakeAgent: { type: 'boolean', description: '任务结束（成功、失败或取消）后是否唤醒 Agent；默认 true。' },
      },
      required: ['botId', 'task'],
    },
    execute: async (args, context) => {
      if (args.wakeAgent !== undefined && typeof args.wakeAgent !== 'boolean') throw new Error('wakeAgent 必须是布尔值')
      if (args.taskId !== undefined && (typeof args.taskId !== 'string' || !args.taskId.trim())) throw new Error('taskId 必须是非空字符串')
      const wakeAgent = args.wakeAgent as boolean | undefined ?? true
      const task = String(args.task ?? '').trim()
      const background = String(args.context ?? '').trim()
      const module = await findBotModule(String(args.botId ?? ''))
      if (!module) throw new Error(`找不到 Bot：${String(args.botId ?? '')}`)
      const { id, name, agentVisible } = module.definition
      const message = context.userMessage?.trim() ?? ''
      if (!agentVisible || context.automaticTurn || ![id, name].some(target => explicitlyRequested(message, target))) {
        throw new Error('仅可委托本轮用户明确指定的可见 Bot，请自行处理其他任务')
      }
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
        interactionType: module.definition.interactionType,
        status: 'queued',
        wakeAgent: module.definition.interactionType !== 'stateless' && wakeAgent,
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
