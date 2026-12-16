import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotModule, BotToolContext } from '../../bot/types.js'
import { readTextStrict, writeJson } from '../../../storage/json-store.js'

interface Subscription {
  revision: string
  subscriptionId: string
  time: string
  topic: string
  enabled: boolean
  updatedAt: string
}

async function subscriptions(ctx: BotToolContext) {
  const directory = join(ctx.bot.dataDir, 'subscriptions')
  await mkdir(directory, { recursive: true })
  const items: Subscription[] = []
  for (const name of await readdir(directory)) {
    if (!/^[a-zA-Z0-9-]+\.json$/.test(name)) continue
    const source = await readTextStrict(join(directory, name))
    if (!source) continue
    const { taskId, ...item } = JSON.parse(source)
    const subscriptionId = item.subscriptionId ?? taskId
    if (subscriptionId + '.json' === name) items.push({ ...item, subscriptionId })
  }
  return { directory, items }
}

export const newsBotModule: BotModule = {
  definition: {
    id: 'news', source: 'builtin', interactionType: 'conversation', agentVisible: true,
    name: '资讯', tag: '资讯推送',
    description: '按用户要求联网筛选资讯并逐条通知，支持按电脑本地时间每日推送，通过对话修改主题、条数、发送方式、时间或暂停。',
    tools: ['web_search', 'web_fetch', 'send_notification', 'ask_user_question', 'get_news_subscription', 'set_news_subscription'],
    maxSteps: 12, timeoutMs: 180_000,
  },
  tools: [
    {
      name: 'get_news_subscription', description: '查询每日资讯订阅，不传编号列出全部。每次修改前先查询。',
      parameters: { type: 'object', properties: { subscriptionId: { type: 'string' } }, additionalProperties: false },
      execute: async (args, ctx) => {
        const { items } = await subscriptions(ctx)
        const subscription = args.subscriptionId ? items.find(item => item.subscriptionId === args.subscriptionId) : items.length === 1 ? items[0] : null
        return { subscription: subscription ?? null, subscriptions: args.subscriptionId ? undefined : items, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      },
    },
    {
      name: 'set_news_subscription',
      description: '新增订阅传 create=true；修改或删除时指定 subscriptionId，删除传 remove=true。时间为电脑本地 HH:mm；可单独修改时间、主题或 enabled（暂停/恢复）。保存后后台脚本自动生效，无需重启。',
      parameters: { type: 'object', properties: {
        subscriptionId: { type: 'string' }, create: { type: 'boolean' }, remove: { type: 'boolean' },
        time: { type: 'string', description: '每天的电脑本地时间，严格 HH:mm，例如 08:00' },
        topic: { type: 'string', description: '资讯领域、筛选要求，以及用户指定的每次条数和发送方式；修改时保留仍有效的要求' },
        enabled: { type: 'boolean', description: 'false 暂停，true 恢复；首次默认启用' },
      }, additionalProperties: false },
      execute: async (args, ctx) => {
        const { directory, items } = await subscriptions(ctx)
        if (args.create && (args.subscriptionId !== undefined || args.remove)) throw new Error('新增不能指定编号或删除')
        const previous = args.subscriptionId !== undefined
          ? items.find(item => item.subscriptionId === args.subscriptionId)
          : !args.create && items.length === 1 ? items[0] : undefined
        if (args.subscriptionId !== undefined && !previous) throw new Error('订阅不存在')
        if (!args.create && items.length > 1 && !previous) throw new Error('请指定订阅编号或明确新增')
        const subscriptionId = previous?.subscriptionId ?? randomUUID()
        const file = join(directory, subscriptionId + '.json')
        if (args.remove === true) {
          if (!previous || !args.subscriptionId) throw new Error('删除需要明确订阅编号')
          ctx.signal?.throwIfAborted()
          await rm(file)
          await rm(join(ctx.bot.dataDir, 'deliveries', subscriptionId + '.json'), { force: true })
          return { removed: subscriptionId }
        }
        if (!['time', 'topic', 'enabled'].some(key => args[key] !== undefined)) throw new Error('请提供要修改的时间、主题或启用状态')
        const time = args.time ?? previous?.time
        const topic = args.topic ?? previous?.topic
        if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请提供有效的每日时间 HH:mm')
        if (typeof topic !== 'string' || !topic.trim() || topic.length > 1000) throw new Error('请提供 1 到 1000 字的资讯主题')
        if (args.enabled !== undefined && typeof args.enabled !== 'boolean') throw new Error('enabled 必须为布尔值')
        const subscription: Subscription = {
          revision: randomUUID(), subscriptionId, time, topic: topic.trim(),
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
