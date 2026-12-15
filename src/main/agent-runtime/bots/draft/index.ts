import type { BotModule } from '../../bot/types.js'

/** 单文件 HTML 设计稿 Bot：头像与默认规范由同目录资产提供。 */
export const draftBotModule: BotModule = {
  definition: {
    id: 'draft',
    source: 'builtin',
    taskType: 'persistent',
    agentVisible: true,
    name: 'Draft',
    tag: '设计稿',
    description: '生成可直接在浏览器预览的单文件 HTML 设计稿，涵盖 UI 原型、架构图、产品概念图等。',
    avatarBg: '#5daff8',
    tools: ['read', 'write', 'execute_command', 'ask_user_question'],
    maxSteps: 50,
    timeoutMs: 600_000,
  },
  tools: [],
}
