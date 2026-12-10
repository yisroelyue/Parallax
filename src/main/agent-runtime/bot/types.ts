import type { BotDefinition } from '../../../shared/bot-protocol.js'
import type { ToolContext } from '../tools/types.js'

/**
 * Bot 代码契约（只在主进程内使用，不进 shared、不经 IPC）。
 *
 * 内置 Bot 与用户 Bot（`~/.parallax/bots/<id>/tools.js`）最终都归一化成 `BotModule`：
 * 定义决定身份与白名单，`tools` 是该 Bot 专属的能力实现；
 * 内置 Bot 可用 `formatResult` 在落盘前整理模型的最终回复。
 * 用户工具在主进程内执行，拥有完整 Node 权限（无沙箱，见 AGENTS.md）。
 */
export interface BotToolContext extends ToolContext {
  /** 上报可读执行过程，由宿主保存并实时推送，不进入模型上下文。 */
  reportProgress?: (text: string) => Promise<void>
  /** 当前 Bot 身份与跨任务持久化目录（`~/.parallax/bot-data/<id>/`，已创建） */
  bot: { id: string; dataDir: string }
  /** 调用该 Bot 白名单内的共享工具；不能借此越权调用其他工具 */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>
}

export interface BotToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(args: Record<string, unknown>, context: BotToolContext): Promise<unknown>
}

/** CLI 直连参数：只有进程输入、工作目录、数据目录和取消信号，不携带工具上下文。 */
export interface CliRequest {
  prompt: string
  cwd: string
  dataDir: string
  timeoutMs?: number
  signal?: AbortSignal
  onProgress?: (text: string) => Promise<void>
  /** CLI 正文增量；仅负责展示，完整结果仍由 run 返回并落盘。 */
  onText?: (text: string) => void
}

export interface CliClient {
  run(request: CliRequest): Promise<string>
  dispose(): Promise<void>
}

export interface BotModule {
  definition: BotDefinition
  /** 为当前宿主创建常驻 CLI 客户端，绕过模型与工具注册表。 */
  createCli?: () => CliClient
  /** 该 Bot 专属工具；白名单（definition.tools）不包含的名字不会暴露给模型 */
  tools: BotToolDefinition[]
  /** 模型完成后在主进程内校验并整理最终回复；配置后不推送原始文本 token，抛错会使任务失败 */
  formatResult?: (raw: string) => string
}
