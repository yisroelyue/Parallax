import type { BotModule } from '../../bot/types.js'
import { formatTranslationResult } from './format-result.js'

/**
 * 翻译 Bot 的定义。
 *
 * 一个 Bot 一个目录：身份/能力在本文件；头像与默认规范是同目录的
 * `avatar.svg` / `rules.md`，运行时按 id 读取（见 `services/bot-assets.ts`）。
 * 用户可编辑的规范正文在 `~/.parallax/bots/lingo.md`。
 *
 * 此 Bot 不使用共享工具或专属工具；最终 JSON 由内嵌代码格式化。
 */
export const lingoBotModule: BotModule = {
  definition: {
    id: 'lingo',
    source: 'builtin',
    interactionType: 'stateless',
    agentVisible: false,
    name: 'Lingo',
    tag: '翻译',
    description: '翻译文本并列出原文、译文、语言和定义；歧义最多给出三种主要解释。',
    avatarBg: '#3B6FE0',
    tools: [],
    maxSteps: 1,
    timeoutMs: 120_000,
  },
  tools: [],
  formatResult: formatTranslationResult,
}
