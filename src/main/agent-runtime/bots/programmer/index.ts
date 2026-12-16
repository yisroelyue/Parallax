import type { BotModule } from '../../bot/types.js'

/** Programmer：在指定项目中阅读、修改并验证代码。 */
export const programmerBotModule: BotModule = {
  definition: {
    id: 'programmer',
    source: 'builtin',
    interactionType: 'task',
    agentVisible: true,
    name: 'Programmer',
    tag: '编程开发',
    description: '阅读项目代码，完成编程需求、修复问题、重构与代码审查，并运行必要的检查验证结果。',
    tools: ['deliver_artifact', 'read', 'write', 'edit', 'delete', 'glob', 'grep', 'execute_command', 'ask_user_question'],
    maxSteps: 60,
    timeoutMs: 600_000,
  },
  tools: [],
}
