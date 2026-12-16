import type { BotModule } from '../../bot/types'

export const nameGameBotModule: BotModule = {
  definition: {
    id: 'name-game', name: '你问我猜', tag: '猜人名', source: 'builtin',
    interactionType: 'conversation', agentVisible: true,
    description: '通过对话约定谁出题、谁提问和猜人名，不限次数，可以随时交换角色或再来一局。',
    tools: [], maxSteps: 4, timeoutMs: 120_000,
  },
  tools: [],
}
