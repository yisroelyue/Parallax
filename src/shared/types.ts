/** 设置与各窗口共用的持久化模型。 */

import type { AgentClientMessage, AgentServerMessage } from './agent-protocol'
import type {
  ClipboardAttachmentResult,
  PersistAttachmentInput,
  PersistedAttachment,
} from './attachments'
import type { BotCard, BotRulesSnapshot, BotWelcomePage } from './bot-protocol'
import type { AgentSessionHistoryItem, EntitySessionSnapshot, SessionLogEntry, SessionSummary } from './session'
import type { ConversationPosition, SummonMetrics } from './summon'

export type ApiProtocol = 'openai' | 'anthropic'

export interface ApiProfile {
  id: string
  name: string
  protocol: ApiProtocol
  baseUrl: string
  apiKey: string
  model: string
}

export interface LogCategoryConfig {
  console: boolean
  file: boolean
}

export type RendererLogLevel = 'INFO' | 'WARN' | 'ERROR'

export interface RendererLogEntry {
  level: RendererLogLevel
  scope: string
  message: string
  details?: Record<string, unknown>
}

export interface AppSettings {
  /** 联网搜索使用的 DeepSeek 官方密钥，与聊天模型配置独立。 */
  webSearchApiKey: string
  profiles: ApiProfile[]
  activeProfileId: string
  agentSystemPrompt: string
  agentUsageRules: string
  panelAppIds: string[]
  logCategories: Record<string, LogCategoryConfig>
  /** 用户昵称：消息流 user 标签显示，空串回退「user」 */
  userName: string
  /** 用户头像：data URL，空串回退内置占位图 */
  userAvatar: string
  /** 资料窗口停靠侧；旧配置默认左侧。 */
  sidePanelSide: 'left' | 'right'
}

export interface RuntimeStatus {
  state: 'starting' | 'running' | 'stopped' | 'error'
  /** 内嵌运行时即主进程自身，pid 用于日志排查 */
  pid: number | null
  message?: string
}

export type WindowName = 'conversation' | 'summon' | 'sidePanel' | 'notification' | 'notificationContent' | 'selectionAnalysis'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export type ThemeName = 'light' | 'dark'
export type StartupAnimation = 'pulse' | 'tiles' | 'type' | 'progress'

/** 界面偏好按模块扩展；版本号用于后续结构迁移。 */
export interface UiSettings {
  version: 1
  contacts: {
    order: string[]
  }
}

/** 左区布局只记录隐藏项；新增区块默认显示。 */
export interface MenuLayout {
  hiddenLeftPanelIds: string[]
}

/** 左侧 Bot 与应用栏最近使用顺序。 */
export interface PanelRecentItems {
  apps: string[]
  bots: string[]
}

export interface PanelAppItem {
  id: string
  name: string
}

/** 密码本条目：标题与自由文本正文，整体加密保存。 */
export interface VaultEntry {
  id: string
  title: string
  content: string
  createdAt: string
}

export interface VaultStatus {
  hasVault: boolean
  unlocked: boolean
  count: number
}

/** 待办类型集合（类型 → 图标的映射在渲染层维护，这里只定唯一来源）。 */
export const TODO_TYPES = ['optimize', 'fix', 'test', 'design', 'idea', 'organize'] as const
export type TodoType = (typeof TODO_TYPES)[number]
/** 新建待办的默认类型。 */
export const TODO_TYPE_DEFAULT: TodoType = 'optimize'

/** 未知值是否为合法待办类型（主进程参数消毒用）。 */
export function isTodoType(value: unknown): value is TodoType {
  return typeof value === 'string' && (TODO_TYPES as readonly string[]).includes(value)
}

/** 新建 / 编辑待办时提交的字段（标题可留空，展示时用正文前几字兜底）。 */
export interface TodoDraft {
  title: string
  content: string
  type: TodoType
}

/**
 * 待办事项：`title` 是可空的标题，`content` 是正文；
 * 旧数据只有一段文本（存在 `title` 字段里），读取时迁移为「正文、标题留空」。
 */
export interface TodoItem extends TodoDraft {
  id: string
  completed: boolean
  important: boolean
  createdAt: string
}

export interface PersonalityResolution {
  key: string | null
  candidates: string[]
}

/** Token 用量统计：LLM 返回 usage 的累计（统计口径，非计费账单） */
export interface TokenUsageTotals {
  inputTokens: number
  outputTokens: number
  requests: number
  /** 输入中命中服务端前缀缓存的 token（已含在 inputTokens 内，展示时不要与 inputTokens 相加） */
  cacheReadTokens: number
}

export interface TokenUsageDayStat extends TokenUsageTotals {
  /** 本地日期 YYYY-MM-DD */
  date: string
}

export interface TokenUsageModelStat extends TokenUsageTotals {
  model: string
}

export interface TokenUsageToday extends TokenUsageTotals {
  /** 今天发生过请求的模型数 */
  activeModels: number
}

export interface TokenUsageSnapshot {
  /** 近 7 天（含今天）逐日合计，升序、无数据的天补零 */
  days: TokenUsageDayStat[]
  /** 近 7 天按模型合计，按消耗降序 */
  models: TokenUsageModelStat[]
  today: TokenUsageToday
  totals: TokenUsageTotals
}

/** 记忆条目：只保留两类 kind——偏好、长期资料。最近做过什么由归档段落摘要提供，不再写入记忆。 */
export type MemoryKind = 'preference' | 'reference'
export type MemoryStatus = 'active' | 'superseded' | 'stale'

export interface MemoryItem {
  id: string
  kind: MemoryKind
  content: string
  /** 来源段落 id，用户直接输入时为空 */
  sourceSegment?: string
  createdAt: string
  updatedAt: string
  /** 被本条取代的旧记忆 id */
  supersedes?: string
  status: MemoryStatus
}


/** 当前上下文中的一条消息投影：图片等非文本部分已丢弃，只保留可读文本。 */
export interface ContextMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** 所属回合号（system 前缀无回合） */
  turn?: number
  /** 正文纯文本 */
  text: string
  /** 仅 CLI 直连消息携带：该轮实际使用的工作目录，不属于正文提示词。 */
  cliCwd?: string
  /** assistant 的工具调用，格式 name(args) */
  toolCalls?: string[]
  /** tool 结果对应的调用 id */
  toolCallId?: string
  /** 应用内部事件（Bot 启动/终态通知）：以 user 角色传输，但不是用户发言 */
  internal?: boolean
  /** 内部事件的来源标签：正文开头【】里的 Bot 名（多个用顿号连接）；缺省时视图回退「应用事件」 */
  label?: string
}

/** 上下文携带的工具定义投影：只含名称与描述，参数 schema 不进视图。 */
export interface ContextTool {
  name: string
  description: string
}

/** 当前上下文快照：runtime 会话中即将随下次请求发给 LLM 的消息投影（含 system 前缀）。 */
export interface ContextSnapshot {
  messages: ContextMessage[]
  /** 上下文来源或可见范围的说明，避免把 CLI 聊天投影当成完整模型输入。 */
  notice?: string
  /** 随请求发送的工具定义（紧凑投影） */
  tools: ContextTool[]
  /** 是否因长度预算截断 */
  truncated: boolean
}

/** 轨迹记录类型：LLM 请求 / 回复；对话级 agent.error 事件与它们按时间合并展示。 */
export type TraceRecordType = 'request' | 'reply' | 'agent.error'

/** 轨迹中的一次工具调用（回复记录用）。 */
export interface TraceToolCall {
  id?: string
  name: string
  arguments?: unknown
}

/** 轨迹中的 token 用量（两条链路字段一致）。 */
export interface TraceUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/**
 * 一条轨迹记录（一行一条 JSON）：request / reply 是 LLM 往返的完整记录，
 * agent.error 是对话级非 LLM 事件。字段按 type 取用，落盘前已脱敏。
 */
export interface TraceRecord {
  at: string
  /** 兼容旧轨迹；新会话不再写 round。 */
  round?: number
  type: TraceRecordType
  /** 所属实体 key（agent / bot:<id>） */
  entity?: string
  /** 所属会话回合 */
  turn?: number
  provider?: string
  url?: string
  model?: string
  /** 完整请求体（内联图片等载荷已省略；密钥不落盘） */
  body?: unknown
  /** 回复正文 */
  content?: string
  /** 回复中的工具调用 */
  toolCalls?: TraceToolCall[]
  usage?: TraceUsage | null
  durationMs?: number
  /** 请求失败时写进 reply 的错误 */
  error?: { code?: string; message: string }
  /** agent.error 的错误码与消息 */
  code?: string
  message?: string
  /** 单条超过 4MB 被替换正文 */
  truncated?: boolean
  originalBytes?: number
}

export interface MemoryInput {
  content: string
  kind: MemoryKind
  sourceSegment?: string
  supersedes?: string
}

/** viewer:read-file 结果：成功返回去 BOM 后的正文与文件名，失败返回可读错误。 */
export type ViewerReadFileResult =
  | { ok: true; content: string; fileName: string }
  | { ok: false; error: string }

/** viewer 显示模式：阅读（渲染视图）/ 编辑（原文编辑），主进程菜单与渲染层共用。 */
export type ViewerMode = 'read' | 'edit'

/** viewer:write-file 结果：成功仅 ok，失败返回可读错误。 */
export type ViewerWriteFileResult = { ok: true } | { ok: false; error: string }

/** photo:read-file 结果：成功返回可直接给 <img> 的 dataUrl 与文件名、字节数。 */
export type PhotoReadFileResult =
  | { ok: true; dataUrl: string; fileName: string; byteSize: number }
  | { ok: false; error: string }

/** photo:write-file 结果：成功返回实际写入路径（导出副本取名用），失败返回可读错误。 */
export type PhotoWriteFileResult = { ok: true; path: string } | { ok: false; error: string }

/** 受控浏览器状态：端口、是否在跑、找到的浏览器可执行文件与 profile 目录。 */
export interface BrowserStatus {
  port: number
  running: boolean
  /** 本机找到的 Chrome / Edge 路径；没有则为 null */
  executable: string | null
  profileDir: string
  /** 启动失败原因（open 专用），成功或仅查询时不带 */
  error?: string
}

/** preload 暴露到 renderer 的最小 API，`window.parallax`。 */
export interface ParallaxApi {
  getVersion(): Promise<string>
  writeRendererLog(entry: RendererLogEntry): Promise<void>
  getSettings(): Promise<AppSettings>
  saveSettings(settings: AppSettings): Promise<AppSettings>
  sidePanel: {
    open(page?: 'task' | 'todos' | 'memory' | 'artifacts' | 'vault' | 'settings'): Promise<void>
    close(): Promise<void>
    toggle(): Promise<void>
    onNavigate(listener: (page: string) => void): () => void
    onVisibilityChanged(listener: (visible: boolean) => void): () => void
  }
  notification: {
    content(): Promise<import('./notification').DesktopNotification | null>
    visible(): Promise<import('./notification').DesktopNotification[]>
    onChanged(listener: (items: import('./notification').DesktopNotification[]) => void): () => void
    dismiss(id: string): Promise<void>
    open(id: string): Promise<void>
    setInputContext(entityKey: string): Promise<void>
    resize(height: number): Promise<void>
  }
  getRuntimeStatus(): Promise<RuntimeStatus>
  restartRuntime(): Promise<RuntimeStatus>
  onRuntimeStatusChanged(listener: (status: RuntimeStatus) => void): () => void
  onSettingsChanged(listener: (settings: AppSettings) => void): () => void
  onAppEvent(listener: (event: string) => void): () => void
  agent: {
    send(message: AgentClientMessage): Promise<void>
    onEvent(listener: (message: AgentServerMessage) => void): () => void
  }
  /** 会话实体：快照、上下文、请求报文、日志、列表、清空 */
  session: {
    /** 当前会话快照；还没有会话时 sessionId 为 null、messages 为空 */
    current(entityKey: string): Promise<EntitySessionSnapshot>
    /** 查看主 Agent 当前上下文（输入坞「查看当前上下文」） */
    context(entityKey: string): Promise<ContextSnapshot>
    /** 原生选区菜单：复制由主进程完成，返回是否选择了分析。 */
    selectionMenu(text: string): Promise<boolean>
    openAnalysis(id: string, entityKey: string, text: string): Promise<void>
    closeAnalysis(id: string): Promise<void>
    analysisText(): Promise<string | null>
    analyze(question: string): Promise<string>
    /** 查看该实体的请求报文，合并 logs 里的错误（输入坞「查看轨迹」） */
    trace(entityKey: string): Promise<TraceRecord[]>
    /** 该实体会话日志（最近 N 条） */
    logs(entityKey: string, limit?: number): Promise<SessionLogEntry[]>
    /** 会话摘要：主 Agent + 所有持久任务 */
    list(): Promise<SessionSummary[]>
    agentHistory(): Promise<AgentSessionHistoryItem[]>
    restoreAgent(sessionId: string): Promise<void>
    /** 清空当前会话：旧目录保留，立即新建会话；返回新会话 id */
    clear(entityKey: string): Promise<string>
  }
  /** 记忆库能力：页面后续接入，本期先暴露 IPC */
  memory: {
    list(kind?: MemoryKind): Promise<MemoryItem[]>
    remember(input: MemoryInput): Promise<MemoryItem>
    update(id: string, patch: Partial<MemoryInput>): Promise<MemoryItem | null>
    remove(id: string): Promise<void>
    /** 清空全部记忆（物理删除，不可恢复） */
    clear(): Promise<void>
  }
  attachments: {
    /** 读剪贴板附件（文件/截图），无附件返回 null */
    readClipboard(): Promise<ClipboardAttachmentResult>
    readClipboardText(): Promise<string>
    /** 发送前把附件落到该实体当前会话目录，返回相对路径 */
    persist(entityKey: string, items: PersistAttachmentInput[]): Promise<PersistedAttachment[]>
    /** 历史附件缩略图（data URL）；非图片/失效返回 null */
    thumbnail(entityKey: string, localPath: string): Promise<string | null>
    /** 读取附件原始内容（/retry 重发历史附件） */
    readContent(entityKey: string, localPath: string): Promise<{ dataBase64: string; sizeBytes: number } | null>
    /** 用系统默认程序打开非图片附件 */
    openFile(entityKey: string, localPath: string): Promise<boolean>
    /** /file：选择任意文件，取消返回 null */
    pickFile(): Promise<string | null>
    /** Shift+Ctrl+V 全局热键读到附件后的推送 */
    onClipboardPush(listener: (result: ClipboardAttachmentResult) => void): () => void
  }
  artifacts: {
    list(): Promise<ArtifactFile[]>
    add(input: { name: string; content: string }): Promise<ArtifactFile>
    open(name: string): Promise<boolean>
    /** 删除成品目录根层的文件或文件夹（不可恢复），成功返回 true */
    delete(name: string): Promise<boolean>
    openDirectory(): Promise<boolean>
    onChanged(listener: (item?: ArtifactFile) => void): () => void
  }
  bots: {
    prepare(botId: string, title: string): Promise<import('./session').SessionEntity>
    list(): Promise<BotCard[]>
    welcome(botId: string): Promise<BotWelcomePage | null>
    delete(botId: string): Promise<void>
    rules(botId: string): Promise<BotRulesSnapshot>
    saveRules(botId: string, content: string): Promise<BotRulesSnapshot>
    resetRules(botId: string): Promise<BotRulesSnapshot>
    onRulesChanged(listener: (snapshot: BotRulesSnapshot) => void): () => void
  }
  panel: {
    apps(): Promise<PanelAppItem[]>
    recent(): Promise<PanelRecentItems>
    recordRecent(kind: 'apps' | 'bots', id: string): Promise<PanelRecentItems>
  }
  tasks: {
    list(): Promise<import('./task-protocol').BotTaskSummary[]>
    delete(taskId: string): Promise<void>
    open(taskId: string): Promise<void>
  }
  models: {
    /** /models：在线拉取配置的模型列表（主进程 HTTP） */
    list(profile: ApiProfile): Promise<string[]>
  }
  usage: {
    /** Token 用量统计（LLM 返回 usage 的累计；欢迎页图表数据源） */
    stats(): Promise<TokenUsageSnapshot>
  }
  vault: {
    status(): Promise<VaultStatus>
    setup(pin: string): Promise<VaultStatus>
    unlock(pin: string): Promise<boolean>
    lock(): Promise<VaultStatus>
    list(): Promise<VaultEntry[]>
    copy(id: string): Promise<void>
    add(input: {
      title: string
      content: string
    }): Promise<VaultEntry>
    update(entry: VaultEntry): Promise<void>
    remove(id: string): Promise<void>
  }
  todos: {
    list(): Promise<TodoItem[]>
    add(draft: TodoDraft): Promise<TodoItem>
    toggle(id: string): Promise<void>
    toggleImportant(id: string): Promise<void>
    update(id: string, patch: TodoDraft): Promise<void>
    remove(id: string): Promise<void>
  }
  undo: {
    /** `/rollback`：还原最近一次 Agent 文件改动，返回展示用描述。 */
    last(): Promise<string>
  }
  browser: {
    /** 受控浏览器是否在调试端口上运行、可执行文件与 profile 位置 */
    status(): Promise<BrowserStatus>
    /** 启动或复用受控浏览器；失败时 status.error 带原因，不抛异常 */
    open(): Promise<BrowserStatus>
  }
  prefs: {
    getUiSettings(): Promise<UiSettings>
    saveContactOrder(order: string[]): Promise<UiSettings>
    getPersonality(): Promise<string>
    savePersonality(name: string): Promise<string>
    resolvePersonality(input: string): Promise<PersonalityResolution>
    getMenuTheme(): Promise<ThemeName>
    saveMenuTheme(dark: boolean): Promise<ThemeName>
    onMenuThemeChanged(listener: (theme: ThemeName) => void): () => void
    getStartupAnimation(): Promise<StartupAnimation>
    saveStartupAnimation(animation: StartupAnimation): Promise<StartupAnimation>
    getMenuLayout(): Promise<MenuLayout | null>
    saveMenuLayout(layout: MenuLayout): Promise<void>
  }
  summon: {
    /** 上报卡片实际高度，主进程保持输入卡底部居中。 */
    resize(height: number): Promise<void>
    hide(): Promise<void>
    setHelp(open: boolean): Promise<void>
    openConversation(): Promise<void>
    toggleConversation(): Promise<void>
    syncWindowVisibility(): Promise<void>
    moveConversation(position: ConversationPosition): Promise<void>
    bridge(value: unknown): Promise<boolean>
    onBridge(listener: (value: unknown) => void): () => void
    onVisible(listener: (visible: boolean) => void): () => void
    /** 固定后免于失焦隐藏；状态保留至应用退出。 */
    setPinned(pinned: boolean): Promise<boolean>
    getPinned(): Promise<boolean>
    /** 卡片每次显示时主进程推送，用于聚焦输入框并刷新主题 */
    onFocusInput(listener: () => void): () => void
    /** 失焦时清掉消息卡当前展示，保留输入卡与对话记录。 */
    onDismissMessage(listener: () => void): () => void
    /** 主进程推送紧凑态尺寸上限（显示或切换显示器时） */
    onMetrics(listener: (metrics: SummonMetrics) => void): () => void
    /** 主进程拉起卡片时推送，渲染层据此回到紧凑态 */
    onReset(listener: (hidden: boolean) => void): () => void
    /** 主动读取当前显示器下的尺寸上限（首次挂载时使用）；非卡片窗口返回 null */
    getMetrics(): Promise<SummonMetrics | null>
    /** 输入卡上方透明预留区不拦截鼠标，事件继续转发给渲染层判断命中。 */
    setMousePassthrough(ignore: boolean): Promise<void>
  }
  window: {
    place(bounds: WindowBounds): Promise<void>
    show(): Promise<void>
    hide(): Promise<void>
    minimize(): Promise<void>
    toggleMaximize(): Promise<boolean>
    /** 订阅窗口最大化状态变化；返回取消订阅函数 */
    onMaximizedChanged(listener: (maximized: boolean) => void): () => void
    close(): Promise<void>
  }
  openExternal(url: string): void
  /**
   * 应用通用 IPC：通道须以窗口授权的命名空间前缀开头（`<ns>:<action>`）。
   * 应用窗口仅授权自身 id + 全局通道前缀，全局窗口授权全部已注册应用。
   */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  /**
   * 应用通用推送订阅：与 invoke 同一套命名空间白名单，收主进程
   * `webContents.send` 的授权通道；返回取消订阅函数。
   */
  on(channel: string, listener: (...args: unknown[]) => void): () => void
}

/** ~/.parallax/artifacts/ 根目录下的文件或文件夹。 */
export interface ArtifactFile {
  name: string
  path: string
  kind: 'file' | 'directory'
  updatedAt: number
  sizeBytes: number
}
