import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  BOT_RULES_MAX_CHARS,
  type BotDefinition,
  type BotRulesSnapshot,
} from '../../../shared/bot-protocol.js'
import { botCustomRulesFile } from '../../storage/paths.js'
import { readTextStrict, writeText } from '../../storage/json-store.js'
import { findBot, getBotLoadErrors } from './bot-service.js'
import { readBotAsset } from './bot-assets.js'

/**
 * Bot 规范存取（唯一实现）。
 *
 * 内置 Bot 默认规范来自打包资源；用户 Bot 默认规范来自 `bots/<id>/rules.md`。
 * 两类 Bot 的用户补充都写 `bots/<id>/rules.custom.md`，与默认规范拼接生效。
 * 没有备份、没有审计，覆盖即覆盖。
 */
type BotRulesListener = (snapshot: BotRulesSnapshot) => void

const listeners = new Set<BotRulesListener>()

export function onBotRulesChanged(listener: BotRulesListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notify(snapshot: BotRulesSnapshot): void {
  for (const listener of listeners) {
    try {
      listener(snapshot)
    } catch {
      // 推送失败不阻塞保存
    }
  }
}

async function requireBot(botId: string): Promise<BotDefinition> {
  const bot = await findBot(botId)
  if (bot) return bot
  const failure = (await getBotLoadErrors()).find((error) => error.id === botId)
  if (failure) throw new Error(`Bot「${botId}」加载失败：${failure.message}（${failure.path}）`)
  throw new Error(`找不到 Bot：${botId}`)
}

function normalize(content: string): string {
  return content.replace(/^﻿/, '').replace(/\s+$/, '')
}

function rulesPath(bot: BotDefinition): string {
  return botCustomRulesFile(bot.id)
}

/** 默认规范：运行时读定义目录的 rules.md；文件缺失才回退定义里的兜底字段。 */
async function defaultRulesOf(bot: BotDefinition): Promise<string> {
  const fromFile = await readBotAsset(bot, 'rules.md').catch(() => null)
  const content = normalize(fromFile ?? bot.instructions ?? '')
  if (bot.source === 'user') return content
  if (!content) throw new Error(`Bot「${bot.name}」缺少默认规范文件`)
  return content
}

async function snapshotOf(bot: BotDefinition): Promise<BotRulesSnapshot> {
  const file = rulesPath(bot)
  const raw = await readTextStrict(file).catch(() => null)
  const fileContent = raw == null ? '' : normalize(raw)
  const defaultContent = await defaultRulesOf(bot)
  const content = [defaultContent, fileContent].filter(Boolean).join('\n\n')
  const source = raw != null ? 'file' : 'default'
  const updatedAt = raw == null
    ? undefined
    : (await stat(file).catch(() => null))?.mtime.toISOString()
  return {
    botId: bot.id,
    name: bot.name,
    tag: bot.tag,
    content,
    defaultContent,
    customContent: fileContent,
    source,
    ...(updatedAt ? { updatedAt } : {}),
    chars: content.length,
    path: file,
  }
}

export async function readBotRules(botId: string): Promise<BotRulesSnapshot> {
  const bot = await requireBot(botId)
  return snapshotOf(bot)
}

/** 全量替换用户补充规范；空内容与超长直接拒绝。 */
export async function saveBotRules(botId: string, content: string): Promise<BotRulesSnapshot> {
  const bot = await requireBot(botId)
  const normalized = normalize(content)
  if (!normalized) throw new Error('规范内容不能为空；恢复默认请使用重置')
  if (normalized.length > BOT_RULES_MAX_CHARS) {
    throw new Error(`规范内容超过 ${BOT_RULES_MAX_CHARS} 字符上限（当前 ${normalized.length}）`)
  }
  const file = rulesPath(bot)
  await mkdir(dirname(file), { recursive: true })
  await writeText(file, `${normalized}\n`)
  const snapshot = await snapshotOf(bot)
  notify(snapshot)
  return snapshot
}

/** 恢复默认：删除用户补充文件。 */
export async function resetBotRules(botId: string): Promise<BotRulesSnapshot> {
  const bot = await requireBot(botId)
  await rm(rulesPath(bot), { force: true })
  const snapshot = await snapshotOf(bot)
  notify(snapshot)
  return snapshot
}

/** Bot 会话启动时解析规范：默认 + 用户补充；每次读文件，改完下一次生效。 */
export async function resolveBotRules(bot: BotDefinition): Promise<string> {
  const raw = await readTextStrict(rulesPath(bot)).catch(() => null)
  const fileContent = raw == null ? '' : normalize(raw)
  return [await defaultRulesOf(bot), fileContent].filter(Boolean).join('\n\n')
}
