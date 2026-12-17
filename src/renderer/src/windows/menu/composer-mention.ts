/**
 * 输入框 @Bot 引用：发送解析与输入框高亮共用同一份规则。
 * 引用必须位于文本开头，名称、ID 或标签完整，且引用后紧跟空白或文本结尾。
 */
import type { BotCard } from '@shared/bot-protocol'

export interface BotMentionMatch {
  bot: BotCard
  /** 含 `@` 的完整引用文本，如 `@资讯`。 */
  prefix: string
}

export function matchBotMention(value: string, bots: BotCard[]): BotMentionMatch | undefined {
  if (!value.startsWith('@')) return undefined
  return bots
    .filter(bot => bot.tag !== '加载失败')
    .flatMap(bot => [bot.id, bot.name, bot.tag].map(name => ({ bot, prefix: `@${name}` })))
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find(item => value.startsWith(item.prefix) && (value === item.prefix || /\s/.test(value[item.prefix.length] ?? '')))
}

export interface MentionSegment {
  text: string
  /** true 表示这一段是会被解析成 Bot 调用的引用。 */
  mention: boolean
}

/** 把输入文本切成普通正文与 Bot 引用片段，供输入框高亮层渲染。 */
export function splitMentionSegments(value: string, bots: BotCard[]): MentionSegment[] {
  const match = matchBotMention(value, bots)
  if (!match) return [{ text: value, mention: false }]
  const rest = value.slice(match.prefix.length)
  return [
    { text: match.prefix, mention: true },
    ...(rest ? [{ text: rest, mention: false }] : []),
  ]
}
