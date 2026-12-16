import type { BotModule } from '../../bot/types.js'

/** CodeReviewer：审核默认 changelist，判断代码是否具备提交条件。 */
export const codeReviewerBotModule: BotModule = {
  definition: {
    id: 'code-reviewer',
    source: 'builtin',
    taskType: 'persistent',
    agentVisible: true,
    name: 'CodeReviewer',
    tag: '代码审核',
    description: '审核指定项目默认 changelist 中的代码，检查正确性、回归风险与必要验证，给出是否可提交的结论及具体问题位置。',
    tools: ['deliver_artifact', 'read', 'glob', 'grep', 'execute_command', 'ask_user_question'],
    maxSteps: 60,
    timeoutMs: 600_000,
    avatarBg: '#E5E7EB'
  },
  tools: [],
}
