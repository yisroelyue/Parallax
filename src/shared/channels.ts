/** IPC 通道名集中定义，主进程 / preload 共用，禁止散落魔法字符串。 */
export const IPC = {
  appGetVersion: 'app:get-version',
  rendererLogWrite: 'renderer-log:write',

  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  settingsChanged: 'settings:changed',
  sidePanelOpen: 'side-panel:open',
  sidePanelClose: 'side-panel:close',
  sidePanelToggle: 'side-panel:toggle',
  sidePanelNavigate: 'side-panel:navigate',
  sidePanelVisibilityChanged: 'side-panel:visibility-changed',
  notificationVisible: 'notification:visible',
  notificationChanged: 'notification:changed',
  notificationDismiss: 'notification:dismiss',
  notificationOpen: 'notification:open',
  notificationContent: 'notification:content',
  notificationInputContext: 'notification:input-context',
  notificationResize: 'notification:resize',

  runtimeStatus: 'runtime:status',
  runtimeRestart: 'runtime:restart',
  runtimeStatusChanged: 'runtime:status-changed',

  agentSend: 'agent:send',
  agentEvent: 'agent:event',

  /** 会话实体：快照 / Agent 上下文投影 / 请求报文 / 会话日志 / 摘要列表 / 清空（新建会话） */
  sessionCurrent: 'session:current',
  sessionContext: 'session:context',
  sessionSelectionMenu: 'session:selection-menu',
  sessionAnalysisOpen: 'session:analysis-open',
  sessionAnalysisClose: 'session:analysis-close',
  sessionAnalysisText: 'session:analysis-text',
  sessionAnalyze: 'session:analyze',
  sessionTrace: 'session:trace',
  sessionLogs: 'session:logs',
  sessionList: 'session:list',
  sessionAgentHistory: 'session:agent-history',
  sessionAgentRestore: 'session:agent-restore',
  sessionClear: 'session:clear',
  botsPrepare: 'bots:prepare',
  tasksList: 'tasks:list',
  tasksDelete: 'tasks:delete',
  tasksOpen: 'tasks:open',
  /** 记忆库 CRUD（管理页后续接入） */
  memoryList: 'memory:list',
  memoryRemember: 'memory:remember',
  memoryUpdate: 'memory:update',
  memoryDelete: 'memory:delete',
  memoryClear: 'memory:clear',

  attachmentsReadClipboard: 'attachments:read-clipboard',
  attachmentsReadText: 'attachments:read-text',
  attachmentsPersist: 'attachments:persist',
  attachmentsThumbnail: 'attachments:thumbnail',
  attachmentsContent: 'attachments:content',
  attachmentsOpenFile: 'attachments:open-file',
  attachmentsPickFile: 'attachments:pick-file',
  /** 全局热键 Shift+Ctrl+V 读到附件后的主进程推送 */
  attachmentsClipboardPush: 'attachments:clipboard-push',

  artifactsList: 'artifacts:list',
  artifactsAdd: 'artifacts:add',
  artifactsOpen: 'artifacts:open',
  artifactsDelete: 'artifacts:delete',
  artifactsOpenDirectory: 'artifacts:open-directory',
  artifactsChanged: 'artifacts:changed',

  botsList: 'bots:list',
  botsWelcome: 'bots:welcome',
  botsDelete: 'bots:delete',
  botsRulesRead: 'bots:rules:read',
  botsRulesSave: 'bots:rules:save',
  botsRulesReset: 'bots:rules:reset',
  botsRulesChanged: 'bots:rules:changed',
  panelAppsList: 'panel:apps-list',
  panelRecentGet: 'panel:recent-get',
  panelRecentRecord: 'panel:recent-record',

  modelsList: 'models:list',

  /** 受控浏览器（CDP 通道）：状态查询 / 启动或复用 */
  browserStatus: 'browser:status',
  browserOpen: 'browser:open',

  tokenUsageStats: 'token-usage:stats',

  vaultStatus: 'vault:status',
  vaultSetup: 'vault:setup',
  vaultUnlock: 'vault:unlock',
  vaultLock: 'vault:lock',
  vaultLocked: 'vault:locked',
  vaultSetActive: 'vault:set-active',
  vaultList: 'vault:list',
  vaultCopy: 'vault:copy',
  vaultAdd: 'vault:add',
  vaultUpdate: 'vault:update',
  vaultRemove: 'vault:remove',

  todosList: 'todos:list',
  todosAdd: 'todos:add',
  todosToggle: 'todos:toggle',
  todosToggleImportant: 'todos:toggle-important',
  todosUpdate: 'todos:update',
  todosRemove: 'todos:remove',

  undoLast: 'undo:last',

  prefsGetPersonality: 'prefs:get-personality',
  prefsGetUiSettings: 'prefs:get-ui-settings',
  prefsSaveContactOrder: 'prefs:save-contact-order',
  prefsSavePersonality: 'prefs:save-personality',
  prefsResolvePersonality: 'prefs:resolve-personality',
  prefsGetMenuTheme: 'prefs:get-menu-theme',
  prefsSaveMenuTheme: 'prefs:save-menu-theme',
  prefsMenuThemeChanged: 'prefs:menu-theme-changed',
  prefsGetStartupAnimation: 'prefs:get-startup-animation',
  prefsSaveStartupAnimation: 'prefs:save-startup-animation',
  prefsGetMenuLayout: 'prefs:get-menu-layout',
  prefsSaveMenuLayout: 'prefs:save-menu-layout',

  /** 桌面视频流采集页：主进程下发命令、渲染页回执与变化事件、页面就绪通知 */
  captureCommand: 'capture:command',
  captureReply: 'capture:reply',
  captureReady: 'capture:ready',
  captureChanged: 'capture:changed',

  /** 唤出卡：高度上报 / 收起 / 紧凑+扩展切换 / 显示时聚焦输入框 */
  summonResize: 'summon:resize',
  summonHide: 'summon:hide',
  summonHelp: 'summon:help',
  conversationVisible: 'summon:conversation-visible',
  conversationBridge: 'summon:conversation-bridge',
  conversationOpen: 'summon:conversation-open',
  conversationToggle: 'summon:conversation-toggle',
  summonSyncWindowVisibility: 'summon:sync-window-visibility',
  conversationMove: 'summon:conversation-move',
  summonSetPinned: 'summon:set-pinned',
  summonGetPinned: 'summon:get-pinned',
  summonFocusInput: 'summon:focus-input',
  /** 失焦时仅隐藏消息卡，输入卡保持常驻。 */
  summonDismissMessage: 'summon:dismiss-message',
  /** 主进程下发紧凑态尺寸上限（显示/切换显示器时推送）。 */
  summonMetrics: 'summon:metrics',
  /** 主进程拉起卡片时通知渲染层回到紧凑态。 */
  summonReset: 'summon:reset',
  summonGetMetrics: 'summon:get-metrics',
  /** 输入卡上方透明预留区的鼠标穿透开关。 */
  summonSetMousePassthrough: 'summon:set-mouse-passthrough',

  windowPlace: 'window:place',
  windowShow: 'window:show',
  windowHide: 'window:hide',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  /** 最大化/还原真实状态推送（跨屏切换时原生状态是异步落定的，只能靠事件同步） */
  windowMaximizedChanged: 'window:maximized-changed',
  windowClose: 'window:close',

  appEvent: 'app:event',
  shellOpenExternal: 'shell:open-external',

  // —— apps 命名空间（自治应用通道，应用注册于 main/apps/registry.ts）——
  viewerReadFile: 'viewer:read-file',
  /** 编辑模式 Ctrl+S：把全文写回原文件（invoke） */
  viewerWriteFile: 'viewer:write-file',
  /** 模式切换推送：菜单栏「阅读/编辑模式」点选后主进程发给 viewer 窗口 */
  viewerModeChanged: 'viewer:mode-changed',
  /** menu Bot·应用页入口：无参打开一个空 viewer 窗口 */
  viewerLaunch: 'viewer:launch',
  /** 空态「打开文件」：在调用窗口弹选择器，选中后本窗口加载 */
  viewerOpenFile: 'viewer:open-file',
  photoReadFile: 'photo:read-file',
  /** 保存 / 导出：base64 数据写回磁盘 */
  photoWriteFile: 'photo:write-file',
  /** menu Bot·应用页入口：无参打开一个空 photo 窗口 */
  photoLaunch: 'photo:launch',
  /** 空态「打开图片」：在调用窗口弹选择器，选中后本窗口加载 */
  photoOpenFile: 'photo:open-file',
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
