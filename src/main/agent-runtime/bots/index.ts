import type { BotDefinition } from '../../../shared/bot-protocol.js'
import type { BotModule } from '../bot/types.js'
import { lingoBotModule } from './lingo/index.js'
import { forgeBotModule } from './forge/index.js'
import { draftBotModule } from './draft/index.js'
import { claudeBotModule } from './claude/index.js'
import { codexBotModule } from './codex/index.js'
import { programmerBotModule } from './programmer/index.js'
import { codeReviewerBotModule } from './code-reviewer/index.js'
import { atlasBotModule } from './atlas/index.js'
import { newsBotModule } from './news/index.js'

/**
 * 内置 Bot 注册表：一个 Bot 一个子目录（`bots/<id>/`）。
 *
 * 目录里放定义入口、头像、默认规范，以及该 Bot 的专属工具实现；
 * 用户数据目录（`~/.parallax/bots/<id>/`）里的 Bot 由 `bot-loader` 扫描合并，
 * 同 id 时内置优先。
 */
export const BOT_MODULES: BotModule[] = [lingoBotModule, forgeBotModule, draftBotModule, claudeBotModule, codexBotModule, programmerBotModule, codeReviewerBotModule, atlasBotModule, newsBotModule]

/** 纯定义视图：渲染层与主 Agent 只接触可序列化的 `BotDefinition`。 */
export const BOT_DEFINITIONS: BotDefinition[] = BOT_MODULES.map(module => module.definition)
