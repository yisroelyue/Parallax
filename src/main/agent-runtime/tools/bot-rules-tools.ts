import { readBotRules, saveBotRules } from '../services/bot-rules-store.js'
import type { ToolRegistry } from './types.js'

/**
 * Bot 规范的读写工具（主 Agent 专属）。
 *
 * 规范分两层：默认规范（内置 `bots/<id>/rules.md` 或用户 Bot 的 `bot-rules/<id>/rules.md`）
 * 与用户补充（`~/.parallax/bot-rules/<id>.md`）。最终生效的规范是两者按顺序拼接，
 * 写工具只替换用户补充部分，永远不改默认规范。
 * 与 Bot 信息弹窗共用 `bot-rules-store.ts`，不另写落盘逻辑。
 */
export function registerBotRulesTools(registry: ToolRegistry): void {
  registry.register({
    name: 'read_bot_rules',
    lazy: true,
    summary: '读取 Bot 的默认规范与用户补充',
    description:
      "Read a Bot's rules. Returns defaultContent (the built-in or user Bot definition rules) and " +
      'customContent (the user-added supplement). The effective rules are defaultContent and customContent ' +
      'concatenated in that order. Read this before editing so you keep the parts you do not intend to change.',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: 'Bot 的当前 id、名称或功能标签。' },
      },
      required: ['botId'],
    },
    userTurnOnly: true,
    execute: async (args) => {
      const snapshot = await readBotRules(String(args.botId ?? ''))
      return JSON.stringify({
        botId: snapshot.botId,
        name: snapshot.name,
        tag: snapshot.tag,
        defaultContent: snapshot.defaultContent,
        customContent: snapshot.customContent,
      })
    },
  })

  registry.register({
    name: 'update_bot_rules',
    lazy: true,
    summary: '整体替换 Bot 的用户补充规范',
    description:
      "Replace the user-added supplement (customContent) of a Bot's rules. The default rules are never " +
      'modified; the effective rules stay defaultContent + customContent. Call read_bot_rules first and ' +
      'write the complete supplement you want (it is replaced as a whole, not appended). Empty content is ' +
      "rejected — clearing the supplement is done from the Bot info dialog's reset. Changes take effect " +
      'from the next Bot task.',
    parameters: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: 'Bot 的当前 id、名称或功能标签。' },
        content: { type: 'string', description: 'Complete new user supplement (Markdown). Must not be empty.' },
      },
      required: ['botId', 'content'],
    },
    userTurnOnly: true,
    execute: async (args) => {
      const snapshot = await saveBotRules(String(args.botId ?? ''), String(args.content ?? ''))
      return JSON.stringify({
        ok: true,
        botId: snapshot.botId,
        name: snapshot.name,
        path: snapshot.path,
        customChars: snapshot.customContent.length,
      })
    },
  })
}
