import type { BotModule } from '../../bot/types.js'
import { createCodexClient } from './cli.js'

/** 调度本机 Codex CLI，代码读写交由 CLI 完成。 */
export const codexBotModule: BotModule = {
  createCli: createCodexClient,
  definition: {
    id: 'codex',
    source: 'builtin',
    interactionType: 'task',
    agentVisible: true,
    name: 'Codex',
    tag: 'Codex 代理',
    description: '直接把输入转发给本机 Codex CLI，在桌面目录问答、改代码、执行任务；当前对话保持上下文，清空后新开，答复直接显示在对话记录。',
    tools: [],
    maxSteps: 12,
    timeoutMs: 600_000,
  },
  tools: [],
}
