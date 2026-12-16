import type { BotModule } from '../../bot/types'

export const nameGameBotModule: BotModule = {
  definition: {
    id: 'name-game', name: '你问我猜', tag: '猜人名', source: 'builtin',
    interactionType: 'conversation', agentVisible: true,
    description: '通过对话约定谁出题、谁提问和猜人名，不限次数，可以随时交换角色或再来一局。',
    tools: ['set_answer'], maxSteps: 4, timeoutMs: 120_000,
  },
  tools: [{
    name: 'set_answer',
    description: '仅在你出题的新一局开始时设定人物谜底。同一局只能设定一次，依据已设定的答案作答；用户明确换局后才可再次调用。',
    parameters: {
      type: 'object',
      properties: { answer: { type: 'string', description: '本局人物的完整姓名，必要时附带作品等消歧信息。' } },
      required: ['answer'],
      additionalProperties: false,
    },
    async execute(args) {
      if (typeof args.answer !== 'string' || !args.answer.trim() || args.answer.length > 200) {
        throw new Error('谜底必须是 1 至 200 字符的非空人物姓名')
      }
      // 沿用宿主普通工具调用记录，不另建游戏状态或读取工具。
      return '谜底已设定，请依据本次调用的 answer 回答，不要提前透露姓名。'
    },
  }],
}
