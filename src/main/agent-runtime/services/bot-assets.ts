import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotDefinition } from '../../../shared/bot-protocol.js'
import { PARALLAX_PATHS } from '../../storage/paths.js'

/**
 * Bot 资产目录解析（头像 / 默认规范 / welcome.vue），运行时读取，不经过构建期生成。
 *
 * - 内置 Bot：打包后读 `resources/bots/`，开发 / 测试读源码目录
 *   `src/main/agent-runtime/bots/`（electron-builder 复制头像、规范和 welcome.vue）；
 * - 用户 Bot：直接读 `~/.parallax/bots/<id>/` 下的同名文件。
 */
export function botAssetsRoot(): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const packaged = resources ? join(resources, 'bots') : ''
  if (packaged && existsSync(packaged)) return packaged
  return join(process.cwd(), 'src', 'main', 'agent-runtime', 'bots')
}

/** 多种头像并存时优先沿用 SVG，其次 PNG、JPG。 */
export const BOT_AVATAR_FILES = ['avatar.svg', 'avatar.png', 'avatar.jpg'] as const
export type BotAssetName = typeof BOT_AVATAR_FILES[number] | 'rules.md' | 'welcome.vue'

/** 二进制头像以 base64 传给渲染层，避免按 UTF-8 读取导致图片损坏。 */
export async function readBotAvatar(bot: Pick<BotDefinition, 'id' | 'source'>): Promise<string | null> {
  const mimeTypes = ['image/svg+xml', 'image/png', 'image/jpeg'] as const
  for (const [index, name] of BOT_AVATAR_FILES.entries()) {
    const data = await readFile(botAssetFile(bot, name)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (data) return `data:${mimeTypes[index]};base64,${data.toString('base64')}`
  }
  return null
}

export function botAssetFile(bot: Pick<BotDefinition, 'id' | 'source'>, name: BotAssetName): string {
  if (bot.source === 'user') return join(PARALLAX_PATHS.botsDir, bot.id, name)
  return join(botAssetsRoot(), bot.id, name)
}

/** 读 Bot 资产；缺失返回 null，其余错误照实抛（交给调用方决定是否回退）。 */
export async function readBotAsset(bot: Pick<BotDefinition, 'id' | 'source'>, name: BotAssetName): Promise<string | null> {
  return readFile(botAssetFile(bot, name), 'utf8').catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
}
