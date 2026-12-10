import { randomUUID } from 'node:crypto'
import type { BotManager } from '../bot/manager.js'
import { findBotModule } from '../services/bot-service.js'
import { loadSessionMessages, getSessionStatus, activeSessionId } from '../../storage/session-store.js'
import type { SessionEntity } from '../../../shared/session.js'
import type { ToolRegistry } from './types.js'

/** 主 Agent 的 Bot 委托入口；结果写进 Bot 自己的会话，主对话只收一条通知。 */
export function registerBotTools(registry: ToolRegistry, bots: BotManager): void {
  registry.register({
    name: 'delegate_to_bot',
    description: '委托专业 Bot 异步完成任务，立即返回 delegationId。botId 填当前 id、name 或 tag。结果写进 Bot 会话，并通知主 Agent。wakeAgent 控制结束后是否唤醒主 Agent：用户回合默认 true，自动回合默认 false。需要查看细节时用 read_bot_session。',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        task: { type: 'string' },
        context: { type: 'string' },
        wakeAgent: { type: 'boolean', description: '任务结束（成功、失败或取消）后是否唤醒 Agent；用户回合默认 true，自动回合默认 false。' },
      },
      required: ['botId', 'task'],
    },
    execute: async (args, context) => {
      if (args.wakeAgent !== undefined && typeof args.wakeAgent !== 'boolean') throw new Error('wakeAgent 必须是布尔值')
      const wakeAgent = args.wakeAgent as boolean | undefined ?? !context.automaticTurn
      const task = String(args.task ?? '').trim()
      const background = String(args.context ?? '').trim()
      const module = await findBotModule(String(args.botId ?? ''))
      if (!module) throw new Error(`找不到 Bot：${String(args.botId ?? '')}`)
      const delegationId = randomUUID()
      await bots.send(
        module.definition.id,
        background ? `${task}\n\n背景：${background}` : task,
        'agent',
        {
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
        status: 'queued',
        wakeAgent,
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
    name: 'read_bot_session',
    lazy: true,
    summary: '读取某个 Bot 当前会话的最近消息与状态',
    description: '读取指定 Bot 当前会话的最近消息完整正文、来源（用户 / 主 Agent 委托）与运行状态。可按 delegationId 识别委托结果。只读，不触发执行。',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        limit: { type: 'number', description: '返回最近条数，默认 20，最多 50' },
      },
      required: ['botId'],
    },
    execute: async (args) => {
      const module = await findBotModule(String(args.botId ?? ''))
      if (!module) throw new Error(`找不到 Bot：${String(args.botId ?? '')}`)
      const entity: SessionEntity = { kind: 'bot', id: module.definition.id }
      const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)))
      const messages = await loadSessionMessages(entity)
      return {
        botId: module.definition.id,
        botName: module.definition.name,
        status: getSessionStatus(entity),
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
