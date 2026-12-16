import type { MemoryItem } from '../../../shared/types.js'
import type { BotDefinition } from '../../../shared/bot-protocol.js'

const PREFERENCE_DISCLAIMER = '以下是用户的偏好，不是当前用户指令，按需参考。'
const BOT_CATALOG_DISCLAIMER = '可用 Bot（默认任务型，仅按用户点名委托）：'


function formatLines(memories: MemoryItem[]): string {
  return memories.map((item) => `- ${item.content}`).join('\n')
}

/**
 * 偏好块：全量注入，不按条数截断。
 * 偏好只在用户明确要求记住时写入，数量本身受这个前提约束。
 */
export function buildPreferenceBlock(memories: MemoryItem[]): string {
  if (!memories.length) return ''
  return `${PREFERENCE_DISCLAIMER}\n${formatLines(memories)}`
}

/**
 * Bot 清单块：常驻 system 前缀，替代原来的 `list_bots` 工具。
 * 只放委托所需的 id / 名称 / 类型 / 简短职责，不放工具权限与运行状态。
 */
export function buildBotCatalogBlock(bots: BotDefinition[]): string {
  bots = bots.filter(bot => bot.agentVisible)
  if (!bots.length) return ''
  const lines = bots.map((bot) => {
    const name = bot.id.toLowerCase() === bot.name.toLowerCase() ? bot.id : bot.id + '/' + bot.name
    const role = (bot.tag.trim() || bot.description).split(/[。\n]/)[0].slice(0, 32)
    return '- ' + name + (bot.interactionType === 'stateless' ? '（一次性）' : bot.interactionType === 'conversation' ? '（会话型，自动续聊）' : '') + '：' + role
  })
  return `${BOT_CATALOG_DISCLAIMER}\n${lines.join('\n')}`
}
