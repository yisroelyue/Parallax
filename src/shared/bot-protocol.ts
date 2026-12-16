/** Bot 定义与展示的唯一协议来源。Bot 分内置（代码定义）与用户（`~/.parallax/bots/<id>/`）两种。 */

/** Bot 来源：内置随应用打包；用户 Bot 来自 `~/.parallax/bots/<id>/`，可携带自有工具代码。 */
export type BotSource = 'builtin' | 'user'

/** 一次性执行独立完成；任务型按任务隔离，会话型按 Bot 续聊。 */
export type BotInteractionType = 'stateless' | 'task' | 'conversation'

/** 固定 welcome.vue 编译后的展示资源；缺失时接口返回 null，不在 Bot 定义里配置路径。 */
export interface BotWelcomePage {
  code: string
  css: string
}

export interface BotDefinition {
  interactionType: BotInteractionType
  /** 是否将此 Bot 提供给主 Agent 的 Bot 清单。 */
  agentVisible: boolean
  /** 稳定标识：ASCII slug，落盘 botId / 最近使用记录都用它，不随显示名变化 */
  id: string
  /** 来源：决定规范/头像/数据目录从仓库还是用户目录读取 */
  source: BotSource
  /** 显示名，支持中文或英文 */
  name: string
  /** 功能标签：卡片上的短标签（如「翻译」），与长描述分开 */
  tag: string
  /** 功能描述：卡片副标题、@ 面板行、system 前缀 Bot 清单 */
  description: string
  /** 可选兜底规范：正常情况下运行时读 `bots/<id>/rules.md`，只有文件缺失时才用它 */
  instructions?: string
  /** 共享工具、工具组（如 browser）与自有工具名；执行前统一展开工具组。 */
  tools: string[]
  /** 可选兜底头像：正常情况下运行时读 `bots/<id>/avatar.svg / avatar.png / avatar.jpg` */
  icon?: string
  /** 头像底色（CSS 颜色）：垫在 SVG 下面 */
  avatarBg?: string
  maxSteps: number
  timeoutMs: number
}

/** 渲染层 Bot 面板条目，不包含指令正文和本地资源路径。 */
export interface BotCard {
  interactionType: BotInteractionType
  agentVisible: boolean
  id: string
  source: BotSource
  name: string
  tag: string
  description: string
  /** 能力清单：共享工具、工具组与 Bot 自有工具名 */
  tools: string[]
  /** 是否支持模型请求轨迹；与当前是否已有轨迹记录无关。 */
  supportsTrace?: boolean
  /** 已归一化的可渲染头像 URL（SVG / PNG / JPG 文件转 data URL） */
  avatar: string
  /** 头像底色：垫在透明/无背景的 SVG 下面 */
  avatarBg?: string
}

/** Bot 规范字符上限：只在 Bot 会话的 system prompt 里使用，16000 字符约 4k token。 */
export const BOT_RULES_MAX_CHARS = 16_000

/**
 * Bot 规范快照：内置默认来自打包资源，用户默认来自 `bots/<id>/rules.md`；
 * 用户补充统一保存在 `bots/<id>/rules.custom.md`。
 */
export interface BotRulesSnapshot {
  botId: string
  name: string
  tag: string
  content: string
  /** Bot 定义目录里的原始规范，只读展示 */
  defaultContent: string
  /** 独立补充文件内容；未创建时为空 */
  customContent: string
  source: 'file' | 'default'
  /** 文件最后修改时间（ISO）；文件不存在时没有该值 */
  updatedAt?: string
  chars: number
  /** 规范文件绝对路径，UI 展示用 */
  path: string
}
