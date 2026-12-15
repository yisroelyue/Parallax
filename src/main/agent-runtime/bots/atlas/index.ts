import type { BotModule } from '../../bot/types.js'

/** 百科问答 Bot：默认规范放在同目录，后续通过工具白名单扩展检索能力。 */
export const atlasBotModule: BotModule = {
  definition: {
    id: 'atlas',
    source: 'builtin',
    taskType: 'one-shot',
    agentVisible: false,
    name: 'Atlas',
    tag: '百科',
    description: '解答科学、历史、人文与日常百科问题，解释概念、原理和背景，区分已知事实与不确定信息。',
    tools: [],
    maxSteps: 1,
    timeoutMs: 120_000,
    avatarBg: '#50a773',
  },
  tools: [],
}
