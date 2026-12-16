import type { BotCard } from '../../shared/bot-protocol'
import { lstat, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { getBotLoadErrors, loadBotModules } from '../agent-runtime/services/bot-service'
import { readBotAvatar } from '../agent-runtime/services/bot-assets'
import { getSessionStatus, botExecutionEntities, listBotTasks, deleteBotTask } from '../storage/session-store'
import { PARALLAX_PATHS, sessionEntityDir } from '../storage/paths'
import { flushSessionLogs } from '../agent-runtime/session-log'
import { flushSessionTrace } from '../agent-runtime/trace-log'
import { stopBotBackgrounds } from '../agent-runtime/services/bot-background'

/** 规范读写与变更订阅：主进程 IPC 与 Agent 工具共用同一实现。 */
export {
  readBotRules, resetBotRules, saveBotRules, onBotRulesChanged,
} from '../agent-runtime/services/bot-rules-store'

/** 默认头像：Bot 未配头像文件时兜底 */
const FALLBACK_AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="#5F6368"/><circle cx="24" cy="19" r="7.5" fill="#fff" fill-opacity=".92"/><path d="M9 41c1.5-7.5 7.6-11 15-11s13.5 3.5 15 11" fill="#fff" fill-opacity=".92"/></svg>',
)}`

/** 内联 SVG / data URL → 可渲染 URL；空值走默认头像 */
function toAvatarSource(icon: string | undefined): string {
  const value = icon?.trim()
  if (!value) return FALLBACK_AVATAR
  return value.startsWith('data:') ? value : `data:image/svg+xml,${encodeURIComponent(value)}`
}

/**
 * 面板投影只含展示字段，完整定义（含规范正文）不经 IPC 发给渲染层。
 * 头像每次调用都从磁盘读，支持 avatar.svg / avatar.png / avatar.jpg。
 */
export async function listBotCards(): Promise<BotCard[]> {
  const cards = await Promise.all((await loadBotModules()).map(async module => {
    const bot = module.definition
    const avatar = await readBotAvatar(bot).catch(() => null)
    return {
      id: bot.id,
      interactionType: bot.interactionType,
      agentVisible: bot.agentVisible,
      source: bot.source,
      name: bot.name,
      tag: bot.tag,
      description: bot.description,
      tools: bot.tools,
      supportsTrace: !module.createCli,
      avatar: toAvatarSource(avatar ?? bot.icon),
      ...(bot.avatarBg ? { avatarBg: bot.avatarBg } : {}),
    }
  }))
  // 加载失败的用户 Bot 也占一张卡：协议写错时用户能在列表里看到原因，而不是 Bot 静默消失
  const failed = (await getBotLoadErrors()).map(error => ({
    id: error.id,
    source: 'user' as const,
    interactionType: 'task' as const,
    agentVisible: false,
    name: error.id,
    tag: '加载失败',
    description: error.message,
    tools: [],
    supportsTrace: false,
    avatar: FALLBACK_AVATAR,
  }))
  return [...cards, ...failed]
}

/** 删除用户 Bot 的整个目录；在主进程重新核对来源与路径，不能信任渲染层传来的标记。 */
export async function deleteUserBot(botId: string): Promise<void> {
  const root = resolve(PARALLAX_PATHS.botsDir)
  const target = resolve(root, botId)
  if (!botId || botId === '.' || botId === '..' || dirname(target) !== root) throw new Error('Bot 标识无效')
  const card = (await listBotCards()).find(item => item.id === botId && item.source === 'user')
  if (!card) throw new Error('只能删除现有的自定义 Bot')
  await listBotTasks()
  const executions = botExecutionEntities(botId)
  if (executions.some(entity => getSessionStatus(entity) !== 'idle')) {
    throw new Error('该 Bot 正在执行或等待回复，请等待结束或取消后再删除')
  }
  const stat = await lstat(target)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Bot 目录无效')
  const resumeBackground = await stopBotBackgrounds(botId)
  try {
    for (const entity of executions) {
      await Promise.all([flushSessionLogs(entity), flushSessionTrace(entity)])
      if (entity.kind === 'bot' && (entity.taskId || entity.conversation)) await deleteBotTask(entity)
    }
    await rm(target, { recursive: true, force: false })
    // 会话与定义分根；删除 Bot 时一并清掉，避免孤儿会话。
    await rm(sessionEntityDir({ kind: 'bot', id: botId }), { recursive: true, force: true })
  } finally {
    resumeBackground()
  }
}
