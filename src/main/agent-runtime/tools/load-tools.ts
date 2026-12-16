import type { ToolRegistry } from './types.js'

/** 一次最多加载几个入口（工具或工具组）；组内成员不占额外名额。 */
const MAX_TOOLS_PER_CALL = 5

/**
 * 懒加载工具（主 Agent 专用）。
 *
 * 不常用工具（memory / segment / schedule / bot 规范读写）标 `lazy`，默认不进请求的
 * tools 数组，只在 system 前缀的工具索引里出现。模型按索引里的名字调用本工具激活后，
 * 本会话内后续步骤即可直接调用。
 */
export function registerLoadTools(registry: ToolRegistry): void {
  registry.register({
    name: 'load_tools',
    description:
      'Load deferred tools so they become callable. Deferred tools are listed only in the tool index; ' +
      'call this with their exact tool or group names (up to 5 entries at a time; a group loads all its members), then call tools directly in the same or later ' +
      'steps of this conversation.',
    parameters: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_TOOLS_PER_CALL,
          description: 'Tool or group names exactly as listed in the tool index.',
        },
      },
      required: ['names'],
    },
    execute: async (args, ctx) => {
      if (!ctx.activateTools) throw new Error('当前回合不支持加载工具')
      const requested = Array.isArray(args.names) ? args.names.map(String).filter(Boolean) : []
      const entries = [...new Set(requested)].slice(0, MAX_TOOLS_PER_CALL)
      if (!entries.length) throw new Error('names 不能为空')
      const names = registry.expandNames(entries)
      const unknown = names.filter((name) => {
        const tool = registry.get(name)
        if (!tool?.lazy || tool.botOnly || tool.internalOnly || (ctx.automaticTurn && tool.userTurnOnly)) return true
        // 自动回合的 allowed 白名单之外的工具即使 lazy 也不可加载
        return Boolean(ctx.allowedTools && !ctx.allowedTools.includes(name))
      })
      const loaded = ctx.activateTools(names.filter((name) => !unknown.includes(name)))
      return JSON.stringify({ loaded, ...(unknown.length ? { unknown } : {}) })
    },
  })
}
