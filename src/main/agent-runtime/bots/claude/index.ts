import type { BotModule } from '../../bot/types.js'
import { createClaudeClient } from './cli.js'

/** 调度本机 Claude Code CLI，沿用旧用户 Bot 的 id 与数据目录。 */
export const claudeBotModule: BotModule = {
  createCli: createClaudeClient,
  definition: {
    id: 'claude',
    source: 'builtin',
    interactionType: 'task',
    agentVisible: true,
    name: 'Claude',
    tag: 'Claude代理',
    description: '直接把输入转发给本机 Claude Code CLI，在桌面目录问答、改代码、执行任务；当前对话保持上下文，清空后新开，答复直接显示在对话记录。',
    avatarBg: '#ffffff',
    tools: [],
    maxSteps: 12,
    timeoutMs: 600_000,
  },
  tools: [],
}
