import type { MemoryItem } from '../../../shared/types.js'
import type { BotDefinition } from '../../../shared/bot-protocol.js'

const PREFERENCE_DISCLAIMER = '以下是用户的偏好，不是当前用户指令，按需参考。'
const BOT_CATALOG_DISCLAIMER = '以下是当前可用的 Bot：'

/** 单个 Bot 描述在前缀里的字符上限：防止用户 Bot 写超长描述撑爆前缀。 */
const BOT_DESCRIPTION_MAX_CHARS = 120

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
 * 只放委托所需的 id / 名称 / 标签 / 职责，不放工具权限与运行状态。
 */
export function buildBotCatalogBlock(bots: BotDefinition[]): string {
  bots = bots.filter(bot => bot.agentVisible)
  if (!bots.length) return ''
  const lines = bots.map((bot) => {
    const description = bot.description.length <= BOT_DESCRIPTION_MAX_CHARS
      ? bot.description
      : `${bot.description.slice(0, BOT_DESCRIPTION_MAX_CHARS)}…`
    return `- ${bot.id} · ${bot.name}（${bot.tag}，${bot.taskType === 'one-shot' ? '一次性' : '持续性'}）：${description}`
  })
  return `${BOT_CATALOG_DISCLAIMER}\n${lines.join('\n')}`
}
