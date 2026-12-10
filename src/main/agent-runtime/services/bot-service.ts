import type { BotDefinition } from '../../../shared/bot-protocol.js'
import {
  findBotModule, loadBotCatalog, loadBotModules, type BotLoadError,
} from './bot-loader.js'

/**
 * Bot 汇总入口：内置定义（`agent-runtime/bots/<id>/`）+ 用户目录
 * （`~/.parallax/bots/<id>/`），详细扫描与校验见 `bot-loader.ts`。
 *
 * 渲染层与主 Agent 只接触可序列化的 `BotDefinition`；
 * 带工具的 `BotModule` 只在主进程内使用。
 */
export async function loadBots(): Promise<BotDefinition[]> {
  return (await loadBotModules()).map(module => module.definition)
}

/** 按当前 id / 显示名 / 标签查 Bot（忽略大小写）。 */
export async function findBot(idOrName: string): Promise<BotDefinition | undefined> {
  return (await findBotModule(idOrName))?.definition
}

/** 带工具实现的模块版本，BotManager 执行任务时使用。 */
export { findBotModule, loadBotModules }

/** 用户目录里加载失败的 Bot（id / 文件 / 原因），列表页用于展示。 */
export async function getBotLoadErrors(): Promise<BotLoadError[]> {
  return (await loadBotCatalog()).errors
}

export type { BotLoadError }
