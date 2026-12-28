import { contextBridge, ipcRenderer } from 'electron'
import type { AgentClientMessage, AgentServerMessage } from '../shared/agent-protocol'
import { IPC } from '../shared/channels'
import type {
  ClipboardAttachmentResult,
  PersistAttachmentInput,
  PersistedAttachment,
} from '../shared/attachments'
import type {
  AgentSessionHistoryItem,
  EntitySessionSnapshot,
  SessionLogEntry,
  SessionSummary,
} from '../shared/session'
import type {
  AppSettings,
  ArtifactFile,
  BrowserStatus,
  ContextSnapshot,
  MemoryInput,
  MemoryItem,
  MemoryKind,
  MenuLayout,
  UiSettings,
  ParallaxApi,
  VaultEntry,
  RuntimeStatus,
  RendererLogEntry,
  ThemeName,
  StartupAnimation,
  TodoDraft,
  TokenUsageSnapshot,
  TraceRecord,
  WindowBounds,
} from '../shared/types'
import type { SummonMetrics } from '../shared/summon'
import { toPlain } from '../shared/plain'

/**
 * IPC 参数去代理：实现见 `shared/plain`。
 *
 * 真正必须去代理的位置在渲染层——contextBridge 在参数进入 preload 之前
 * 就序列化，Proxy 会在那一层失败。这里的调用是兜底，覆盖显式方法被
 * 直接传入响应式对象的情况。
 */

/** 所有 invoke 走这里：参数先去代理，避免 Proxy 序列化失败。 */
function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const plainArgs = args.map((arg) => toPlain(arg))
  // 参数克隆失败时 ipcRenderer.invoke 同步抛错（不进 Promise 链），两处都要捕获
  try {
    return ipcRenderer.invoke(channel, ...plainArgs).catch((error: unknown) => {
      reportCloneFailure(channel, plainArgs, error)
      throw error
    })
  } catch (error) {
    reportCloneFailure(channel, plainArgs, error)
    throw error
  }
}

/** 克隆失败时定位到具体字段，写 renderer.log（诊断用，不改变调用结果）。 */
function reportCloneFailure(channel: string, plainArgs: unknown[], error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  if (!/could not be cloned/i.test(message)) return
  const blocker = findCloneBlocker(plainArgs, '$', new Set())
  void ipcRenderer
    .invoke(IPC.rendererLogWrite, {
      level: 'ERROR',
      scope: 'preload.invoke',
      message: `通道 ${channel} 参数无法结构化克隆`,
      details: { blocker },
    })
    .catch(() => undefined)
}

/** 诊断专用：递进测试结构化克隆，返回第一个不可克隆值的路径与类型。 */
function findCloneBlocker(value: unknown, path: string, seen: Set<unknown>): string | null {
  if (value === null) return null
  const type = typeof value
  if (type === 'function') return `${path}: function`
  if (type === 'symbol') return `${path}: symbol`
  if (type !== 'object') return null
  if (seen.has(value)) return null
  seen.add(value)
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = findCloneBlocker(value[index], `${path}[${index}]`, seen)
      if (found) return found
    }
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const found = findCloneBlocker(
        (value as Record<string, unknown>)[key],
        `${path}.${key}`,
        seen,
      )
      if (found) return found
    }
  }
  try {
    structuredClone(value)
    return null
  } catch (inner) {
    const kind = Object.prototype.toString.call(value)
    const reason = inner instanceof Error ? inner.message : String(inner)
    return `${path}: ${kind} (${reason})`
  }
}

/**
 * 主进程经 webPreferences.additionalArguments 注入的命名空间白名单，
 * 通用 invoke 只放行 `^<ns>:` 的通道。显式方法不走这道检查，行为不变。
 */
const NAMESPACE_FLAG = '--parallax-namespaces='
const allowedNamespaces = (process.argv.find((arg) => arg.startsWith(NAMESPACE_FLAG)) ?? '')
  .slice(NAMESPACE_FLAG.length)
  .split(',')
  .filter(Boolean)

function isNamespaceAllowed(channel: string): boolean {
  return allowedNamespaces.some((namespace) => channel.startsWith(`${namespace}:`))
}

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: ParallaxApi = {
  getVersion: () => invoke(IPC.appGetVersion),
  writeRendererLog: (entry: RendererLogEntry) => invoke(IPC.rendererLogWrite, entry),
  getSettings: () => invoke(IPC.settingsGet),
  saveSettings: (settings: AppSettings) => invoke(IPC.settingsSave, settings),
  sidePanel: {
    open: (page) => invoke(IPC.sidePanelOpen, page),
    close: () => invoke(IPC.sidePanelClose),
    toggle: () => invoke(IPC.sidePanelToggle),
    onNavigate: (listener) => subscribe(IPC.sidePanelNavigate, listener),
    onVisibilityChanged: (listener) => subscribe(IPC.sidePanelVisibilityChanged, listener),
  },
  notification: {
    content: () => invoke(IPC.notificationContent),
    visible: () => invoke(IPC.notificationVisible),
    onChanged: (listener) => subscribe(IPC.notificationChanged, listener),
    dismiss: (id) => invoke(IPC.notificationDismiss, id),
    open: (id) => invoke(IPC.notificationOpen, id),
    setInputContext: (entityKey) => invoke(IPC.notificationInputContext, entityKey),
    resize: (height) => invoke(IPC.notificationResize, height),
  },
  getRuntimeStatus: () => invoke(IPC.runtimeStatus),
  restartRuntime: () => invoke(IPC.runtimeRestart),
  onRuntimeStatusChanged: (listener: (status: RuntimeStatus) => void) =>
    subscribe(IPC.runtimeStatusChanged, listener),
  onSettingsChanged: (listener: (settings: AppSettings) => void) =>
    subscribe(IPC.settingsChanged, listener),
  onAppEvent: (listener: (event: string) => void) => subscribe(IPC.appEvent, listener),
  agent: {
    send: (message: AgentClientMessage) => invoke(IPC.agentSend, message),
    onEvent: (listener: (message: AgentServerMessage) => void) =>
      subscribe(IPC.agentEvent, listener),
  },
  session: {
    current: (entityKey: string) =>
      invoke(IPC.sessionCurrent, entityKey) as Promise<EntitySessionSnapshot>,
    context: (entityKey) => invoke(IPC.sessionContext, entityKey) as Promise<ContextSnapshot>,
    selectionMenu: (text) => invoke(IPC.sessionSelectionMenu, text) as Promise<boolean>,
    openAnalysis: (id, entityKey, text) => invoke(IPC.sessionAnalysisOpen, id, entityKey, text),
    closeAnalysis: (id) => invoke(IPC.sessionAnalysisClose, id),
    analysisText: () => invoke(IPC.sessionAnalysisText) as Promise<string | null>,
    analyze: (question) => invoke(IPC.sessionAnalyze, question) as Promise<string>,
    trace: (entityKey: string) =>
      invoke(IPC.sessionTrace, entityKey) as Promise<TraceRecord[]>,
    logs: (entityKey: string, limit?: number) =>
      invoke(IPC.sessionLogs, entityKey, limit) as Promise<SessionLogEntry[]>,
    list: () => invoke(IPC.sessionList) as Promise<SessionSummary[]>,
    agentHistory: () => invoke(IPC.sessionAgentHistory) as Promise<AgentSessionHistoryItem[]>,
    restoreAgent: (sessionId) => invoke(IPC.sessionAgentRestore, sessionId) as Promise<void>,
    clear: (entityKey: string) =>
      invoke(IPC.sessionClear, entityKey) as Promise<string>,
  },
  memory: {
    list: (kind?: MemoryKind) => invoke(IPC.memoryList, kind) as Promise<MemoryItem[]>,
    remember: (input: MemoryInput) => invoke(IPC.memoryRemember, input) as Promise<MemoryItem>,
    update: (id: string, patch: Partial<MemoryInput>) =>
      invoke(IPC.memoryUpdate, id, patch) as Promise<MemoryItem | null>,
    remove: (id: string) => invoke(IPC.memoryDelete, id),
    clear: () => invoke(IPC.memoryClear),
  },
  attachments: {
    readClipboard: () =>
      invoke(IPC.attachmentsReadClipboard) as Promise<ClipboardAttachmentResult>,
    readClipboardText: () => invoke(IPC.attachmentsReadText) as Promise<string>,
    persist: (entityKey: string, items: PersistAttachmentInput[]) =>
      invoke(IPC.attachmentsPersist, entityKey, items) as Promise<PersistedAttachment[]>,
    thumbnail: (entityKey: string, localPath: string) =>
      invoke(IPC.attachmentsThumbnail, entityKey, localPath) as Promise<string | null>,
    readContent: (entityKey: string, localPath: string) =>
      invoke(IPC.attachmentsContent, entityKey, localPath) as Promise<{
        dataBase64: string
        sizeBytes: number
      } | null>,
    openFile: (entityKey: string, localPath: string) =>
      invoke(IPC.attachmentsOpenFile, entityKey, localPath) as Promise<boolean>,
    pickFile: () => invoke(IPC.attachmentsPickFile) as Promise<string | null>,
    onClipboardPush: (listener: (result: ClipboardAttachmentResult) => void) =>
      subscribe(IPC.attachmentsClipboardPush, listener),
  },
  artifacts: {
    list: () => invoke(IPC.artifactsList) as Promise<ArtifactFile[]>,
    add: (input: { name: string; content: string }) =>
      invoke(IPC.artifactsAdd, input) as Promise<ArtifactFile>,
    open: (name: string) => invoke(IPC.artifactsOpen, name) as Promise<boolean>,
    delete: (name: string) => invoke(IPC.artifactsDelete, name) as Promise<boolean>,
    openDirectory: () => invoke(IPC.artifactsOpenDirectory) as Promise<boolean>,
    onChanged: (listener: (item?: ArtifactFile) => void) =>
      subscribe(IPC.artifactsChanged, listener),
  },
  bots: {
    prepare: (botId, title) => invoke(IPC.botsPrepare, botId, title),
    list: () => invoke(IPC.botsList),
    welcome: (botId) => invoke(IPC.botsWelcome, botId),
    delete: (botId) => invoke(IPC.botsDelete, botId),
    rules: (botId) => invoke(IPC.botsRulesRead, botId),
    saveRules: (botId, content) => invoke(IPC.botsRulesSave, botId, content),
    resetRules: (botId) => invoke(IPC.botsRulesReset, botId),
    onRulesChanged: (listener) => subscribe(IPC.botsRulesChanged, listener),
  },
  panel: {
    apps: () => invoke(IPC.panelAppsList),
    recent: () => invoke(IPC.panelRecentGet),
    recordRecent: (kind, id) => invoke(IPC.panelRecentRecord, kind, id),
  },
  tasks: {
    list: () => invoke(IPC.tasksList),
    delete: (taskId) => invoke(IPC.tasksDelete, taskId),
    open: (taskId) => invoke(IPC.tasksOpen, taskId),
  },
  models: {
    list: (profile) => invoke(IPC.modelsList, profile) as Promise<string[]>,
  },
  usage: {
    stats: () => invoke(IPC.tokenUsageStats) as Promise<TokenUsageSnapshot>,
  },
  vault: {
    status: () => invoke(IPC.vaultStatus),
    setup: (pin: string) => invoke(IPC.vaultSetup, pin),
    unlock: (pin: string) => invoke(IPC.vaultUnlock, pin),
    lock: () => invoke(IPC.vaultLock),
    list: () => invoke(IPC.vaultList),
    copy: (id: string) => invoke(IPC.vaultCopy, id),
    add: (input: { title: string; content: string }) =>
      invoke(IPC.vaultAdd, input),
    update: (entry: VaultEntry) => invoke(IPC.vaultUpdate, entry),
    remove: (id: string) => invoke(IPC.vaultRemove, id),
  },
  todos: {
    list: () => invoke(IPC.todosList),
    add: (draft: TodoDraft) => invoke(IPC.todosAdd, draft),
    toggle: (id: string) => invoke(IPC.todosToggle, id),
    toggleImportant: (id: string) => invoke(IPC.todosToggleImportant, id),
    update: (id: string, patch: TodoDraft) => invoke(IPC.todosUpdate, id, patch),
    remove: (id: string) => invoke(IPC.todosRemove, id),
  },
  undo: {
    last: () => invoke(IPC.undoLast),
  },
  browser: {
    status: () => invoke(IPC.browserStatus) as Promise<BrowserStatus>,
    open: () => invoke(IPC.browserOpen) as Promise<BrowserStatus>,
  },
  prefs: {
    getPersonality: () => invoke(IPC.prefsGetPersonality),
    savePersonality: (name: string) => invoke(IPC.prefsSavePersonality, name),
    resolvePersonality: (input: string) =>
      invoke(IPC.prefsResolvePersonality, input),
    getMenuTheme: () => invoke(IPC.prefsGetMenuTheme) as Promise<ThemeName>,
    saveMenuTheme: (dark: boolean) =>
      invoke(IPC.prefsSaveMenuTheme, dark) as Promise<ThemeName>,
    onMenuThemeChanged: (listener: (theme: ThemeName) => void) =>
      subscribe(IPC.prefsMenuThemeChanged, listener),
    getStartupAnimation: () => invoke(IPC.prefsGetStartupAnimation) as Promise<StartupAnimation>,
    saveStartupAnimation: (animation: StartupAnimation) =>
      invoke(IPC.prefsSaveStartupAnimation, animation) as Promise<StartupAnimation>,
    getMenuLayout: () => invoke(IPC.prefsGetMenuLayout) as Promise<MenuLayout | null>,
    getUiSettings: () => invoke(IPC.prefsGetUiSettings) as Promise<UiSettings>,
    saveContactOrder: (order: string[]) => invoke(IPC.prefsSaveContactOrder, order) as Promise<UiSettings>,
    saveMenuLayout: (layout: MenuLayout) => invoke(IPC.prefsSaveMenuLayout, layout) as Promise<void>,
  },
  summon: {
    resize: (height) => invoke(IPC.summonResize, height),
    hide: () => invoke(IPC.summonHide),
    setHelp: (open: boolean) => invoke(IPC.summonHelp, open),
    openConversation: () => invoke(IPC.conversationOpen),
    toggleConversation: () => invoke(IPC.conversationToggle),
    syncWindowVisibility: () => invoke(IPC.summonSyncWindowVisibility),
    moveConversation: position => invoke(IPC.conversationMove, position),
    bridge: (value: unknown) => invoke(IPC.conversationBridge, value),
    onBridge: listener => subscribe(IPC.conversationBridge, listener),
    onVisible: listener => subscribe(IPC.conversationVisible, listener),
    setPinned: (pinned: boolean) => invoke(IPC.summonSetPinned, pinned) as Promise<boolean>,
    getPinned: () => invoke(IPC.summonGetPinned) as Promise<boolean>,
    onFocusInput: (listener: () => void) => subscribe(IPC.summonFocusInput, listener),
    onDismissMessage: (listener: () => void) => subscribe(IPC.summonDismissMessage, listener),
    onMetrics: (listener: (metrics: SummonMetrics) => void) =>
      subscribe(IPC.summonMetrics, listener),
    onReset: (listener: (hidden: boolean) => void) => subscribe(IPC.summonReset, listener),
    getMetrics: () => invoke(IPC.summonGetMetrics) as Promise<SummonMetrics | null>,
    setMousePassthrough: (ignore: boolean) => invoke(IPC.summonSetMousePassthrough, ignore),
  },
  window: {
    place: (bounds: WindowBounds) => invoke(IPC.windowPlace, bounds),
    show: () => invoke(IPC.windowShow),
    hide: () => invoke(IPC.windowHide),
    minimize: () => invoke(IPC.windowMinimize),
    toggleMaximize: () => invoke(IPC.windowToggleMaximize),
    onMaximizedChanged: (listener: (maximized: boolean) => void) =>
      subscribe(IPC.windowMaximizedChanged, listener),
    close: () => invoke(IPC.windowClose),
  },
  openExternal: (url: string) => ipcRenderer.send(IPC.shellOpenExternal, url),
  /** 应用通用 IPC：通道须以窗口授权的命名空间开头（`<ns>:<action>`），参数同样先去代理 */
  invoke: (channel, ...args) => {
    if (!isNamespaceAllowed(channel)) {
      return Promise.reject(new Error(`IPC 通道未授权：${channel}`))
    }
    return invoke(channel, ...args)
  },
  /** 应用通用推送订阅：白名单与 invoke 一致，只收授权命名空间的主进程推送 */
  on: (channel, listener) => {
    if (!isNamespaceAllowed(channel)) {
      console.error(`IPC 通道未授权：${channel}`)
      return () => {}
    }
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void =>
      listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => {
      ipcRenderer.removeListener(channel, wrapped)
    }
  },
}

contextBridge.exposeInMainWorld('parallax', api)
