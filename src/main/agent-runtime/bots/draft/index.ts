import type { BotModule } from '../../bot/types.js'

/** 单文件 HTML 设计稿 Bot：头像与默认规范由同目录资产提供。 */
export const draftBotModule: BotModule = {
  definition: {
    id: 'draft',
    source: 'builtin',
    interactionType: 'task',
    agentVisible: true,
    name: 'Draft',
    tag: '设计稿',
    description: '生成单文件 HTML 设计稿，涵盖 UI 原型、架构图、产品概念图等。请描述清楚需求，bot不负责读取现状，只基于需求设计',
    avatarBg: '#5daff8',
    tools: ['deliver_artifact', 'read', 'grep', 'write', 'edit', 'execute_command', 'ask_user_question'],
    maxSteps: 50,
    timeoutMs: 600_000,
  },
  tools: [],
}
