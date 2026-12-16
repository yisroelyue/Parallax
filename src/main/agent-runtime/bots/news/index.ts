import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BotModule, BotToolContext } from '../../bot/types.js'
import { readTextStrict, writeJson } from '../../../storage/json-store.js'

interface Subscription {
  revision: string
  taskId: string
  time: string
  topic: string
  enabled: boolean
  updatedAt: string
}

function subscriptionFile(ctx: BotToolContext): { file: string; taskId: string } {
  if (ctx.entity?.kind !== 'bot' || !ctx.entity.taskId) throw new Error('资讯订阅需要持续任务')
  return { file: join(ctx.bot.dataDir, 'subscriptions', `${ctx.entity.taskId}.json`), taskId: ctx.entity.taskId }
}

async function readSubscription(file: string): Promise<Subscription | null> {
  const source = await readTextStrict(file)
  return source === null ? null : JSON.parse(source) as Subscription
}

/** 资讯业务工具只修改本 Task 配置，后台脚本自行读取并执行。 */
export const newsBotModule: BotModule = {
  definition: {
    id: 'news', source: 'builtin', taskType: 'persistent', agentVisible: true,
    name: '资讯', tag: '资讯推送',
    description: '按用户要求联网筛选资讯并逐条通知，支持按电脑本地时间每日推送，通过对话修改主题、条数、发送方式、时间或暂停。',
    tools: ['web_search', 'web_fetch', 'send_notification', 'ask_user_question', 'get_news_subscription', 'set_news_subscription'],
    maxSteps: 12, timeoutMs: 180_000,
  },
  tools: [
    {
      name: 'get_news_subscription', description: '查询当前任务的每日资讯订阅配置；未配置时返回 null。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_args, ctx) => ({
        subscription: await readSubscription(subscriptionFile(ctx).file),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    },
    {
      name: 'set_news_subscription',
      description: '创建或修改当前任务的每日资讯订阅。时间为电脑本地 HH:mm；可单独修改时间、主题或 enabled（暂停/恢复）。保存后后台脚本自动生效，无需重启。',
      parameters: { type: 'object', properties: {
        time: { type: 'string', description: '每天的电脑本地时间，严格 HH:mm，例如 08:00' },
        topic: { type: 'string', description: '资讯领域、筛选要求，以及用户指定的每次条数和发送方式；修改时保留仍有效的要求' },
        enabled: { type: 'boolean', description: 'false 暂停，true 恢复；首次默认启用' },
      }, additionalProperties: false },
      execute: async (args, ctx) => {
        if (!['time', 'topic', 'enabled'].some(key => args[key] !== undefined)) throw new Error('请提供要修改的时间、主题或启用状态')
        const { file, taskId } = subscriptionFile(ctx)
        const previous = await readSubscription(file)
        const time = args.time ?? previous?.time
        const topic = args.topic ?? previous?.topic
        if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请提供有效的每日时间 HH:mm')
        if (typeof topic !== 'string' || !topic.trim() || topic.length > 1000) throw new Error('请提供 1 到 1000 字的资讯主题')
        if (args.enabled !== undefined && typeof args.enabled !== 'boolean') throw new Error('enabled 必须为布尔值')
        const subscription: Subscription = {
          revision: randomUUID(), taskId, time, topic: topic.trim(),
          enabled: typeof args.enabled === 'boolean' ? args.enabled : previous?.enabled ?? true,
          updatedAt: new Date().toISOString(),
        }
        ctx.signal?.throwIfAborted()
        await writeJson(file, subscription)
        return { subscription, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, effectiveWithinSeconds: 1 }
      },
    },
  ],
}
