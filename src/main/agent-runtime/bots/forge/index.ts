import type { BotModule } from '../../bot/types.js'

/** 按用户需求创建可热加载的用户 Bot。 */
export const forgeBotModule: BotModule = {
  definition: {
    id: 'forge',
    source: 'builtin',
    interactionType: 'task',
    agentVisible: true,
    name: 'Forge',
    tag: '创建 Bot',
    description: '根据任务需求创建用户 Bot，包括身份、规范、头像，以及必要时的自有工具。',
    avatarBg: '#5c9a4e',
    // 只给创建所需的最小能力：没有 execute_command，避免模型用命令行反复核对写出的文件
    tools: ['deliver_artifact', 'read', 'write', 'ask_user_question'],
    maxSteps: 50,
    timeoutMs: 600_000,
  },
  tools: [],
}
