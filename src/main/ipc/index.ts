import { app, BrowserWindow, clipboard, ipcMain, Menu, shell } from 'electron'
import type { AgentClientMessage } from '../../shared/agent-protocol'
import { IPC } from '../../shared/channels'
import type {
  AppSettings,
  MemoryInput,
  MemoryKind,
  VaultEntry,
  WindowBounds,
} from '../../shared/types'
import {
  clearMemories,
  forgetMemory,
  rememberMemory,
  updateMemoryItem,
} from '../agent-runtime/services/memory/memory-service'
import { listMemories } from '../agent-runtime/services/memory/memory-store'
import { loadTokenUsageSnapshot } from '../storage/token-usage'
import type { PersistAttachmentInput } from '../../shared/attachments'
import {
  openAttachmentFile,
  persistAttachments,
  pickFile,
  readAttachmentContent,
  readAttachmentThumbnail,
  readClipboardAttachment,
  readClipboardText,
} from '../services/attachments'
import { updateLogConfig } from '../services/logs'
import { writeRendererLog } from '../services/renderer-logs'
import { loadUiSettings, saveContactOrder } from '../services/ui-settings'
import { fetchModels } from '../services/models'
import {
  loadMenuTheme,
  loadStartupAnimation,
  loadMenuLayout,
  loadPersonality,
  resolvePersonality,
  saveMenuTheme,
  saveStartupAnimation,
  saveMenuLayout,
  savePersonality,
  saveConversationPosition,
} from '../services/preferences'
import {
  clearEntitySession,
  analyzeSelection,
  getSessionContext,
  getRuntimeStatus,
  getSessionSnapshot,
  listSessions,
  listAgentHistory,
  restoreAgentHistory,
  prepareBotExecution,
  listTasks,
  deleteTask,
  onRuntimeStatus,
  readSessionLogs,
  readSessionTrace,
  restartRuntime,
  sendToAgent,
} from '../services/agent-host'
import { loadSettings, saveSettings } from '../services/settings'
import { getBrowserStatus, openBrowser } from '../services/browser-host'
import { deleteUserBot, listBotCards, readBotRules, resetBotRules, saveBotRules } from '../services/bots'
import { readBotWelcome } from '../services/bot-welcome'
import { loadPanelRecentItems, recordPanelRecentItem } from '../services/panel-recent'
import { APP_REGISTRY } from '../apps/registry'
import {
  addTodo,
  loadTodos,
  parseTodoDraft,
  removeTodo,
  toggleTodo,
  toggleTodoImportant,
  updateTodo,
} from '../services/todos'
import { undoLast } from '../services/undo'
import {
  addEntry,
  entryContent,
  listEntries,
  lockVault,
  onVaultLocked,
  cancelVaultAutoLock,
  scheduleVaultAutoLock,
  removeEntry,
  setupVault,
  unlockVault,
  updateEntry,
  vaultStatus,
} from '../services/vault'
import { addArtifact, deleteArtifact, listArtifacts, openArtifact, openArtifactsDirectory } from '../services/artifacts'
import { dismissNotification, openNotification, visibleNotifications } from '../services/notifications'
import { setNotificationInputContext } from '../services/notifications'
import {
  broadcast,

  getSummonMetrics,
  getWindow,
  getNotificationContent,
  getSelectionAnalysis,
  openSelectionAnalysis,
  closeSelectionAnalysis,
  openSidePanel,
  closeSidePanel,
  toggleSidePanel,
  positionSidePanel,
  hideSummon,
  placeWindow,
  resizeSummon,
  toggleConversationFromSummon,
  hideConversation, showConversation, moveConversation, setSummonHelp, setSummonMousePassthrough,
  getSummonPinned,
  setSummonPinned,
  resizeNotification,
  toggleWindowMaximized,
} from '../windows/manager'

function senderWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function registerIpcHandlers(): void {
  ipcMain.handle(IPC.appGetVersion, () => app.getVersion())
  ipcMain.handle(IPC.rendererLogWrite, (_event, entry: unknown) => writeRendererLog(entry))

  ipcMain.handle(IPC.settingsGet, () => loadSettings())
  ipcMain.handle(IPC.settingsSave, async (_event, value: AppSettings) => {
    const saved = await saveSettings(value)
    updateLogConfig(saved.logCategories)
    positionSidePanel(saved.sidePanelSide)
    broadcast(IPC.settingsChanged, saved)
    return saved
  })
  ipcMain.handle(IPC.sidePanelOpen, (_event, page: unknown) =>
    openSidePanel(['task', 'todos', 'memory', 'artifacts', 'vault', 'settings'].includes(asString(page)) ? asString(page) : undefined),
  )
  ipcMain.handle(IPC.sidePanelClose, () => closeSidePanel())
  ipcMain.handle(IPC.sidePanelToggle, event => {
    if (senderWindow(event) === getWindow('summon')) toggleSidePanel()
  })
  ipcMain.handle(IPC.notificationVisible, () => visibleNotifications())
  ipcMain.handle(IPC.notificationDismiss, (_event, id: unknown) => dismissNotification(asString(id)))
  ipcMain.handle(IPC.notificationOpen, (_event, id: unknown) => openNotification(asString(id)))
  ipcMain.handle(IPC.notificationContent, (event) => getNotificationContent(senderWindow(event)))
  ipcMain.handle(IPC.notificationInputContext, (event, entityKey: unknown) => {
    if (senderWindow(event) === getWindow('summon') || senderWindow(event) === getWindow('conversation')) setNotificationInputContext(asString(entityKey))
  })
  ipcMain.handle(IPC.notificationResize, (event, height: unknown) => {
    if (senderWindow(event) === getWindow('notification')) resizeNotification(Number(height))
  })

  ipcMain.handle(IPC.runtimeStatus, () => getRuntimeStatus())
  ipcMain.handle(IPC.runtimeRestart, () => restartRuntime())
  onRuntimeStatus((status) => broadcast(IPC.runtimeStatusChanged, status))

  ipcMain.handle(IPC.agentSend, async (_event, message: AgentClientMessage) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      throw new Error('非法的 Agent 消息')
    }
    await sendToAgent(message)
  })

  // —— 会话：快照 / 上下文 / 请求报文 / 日志 / 列表 / 清空 ——
  ipcMain.handle(IPC.sessionCurrent, (_event, entityKey: unknown) =>
    getSessionSnapshot(asString(entityKey) || 'agent'),
  )
  ipcMain.handle(IPC.sessionContext, (_e, entityKey: string) => getSessionContext(entityKey))
  ipcMain.handle(IPC.sessionSelectionMenu, (event, text: unknown) => {
    const selected = asString(text)
    const window = senderWindow(event)
    if (!selected.trim() || !window) return false
    return new Promise<boolean>((resolve) => {
      Menu.buildFromTemplate([
        { label: '复制', click: () => clipboard.writeText(selected) },
        { label: '分析', click: () => resolve(true) },
      ]).popup({ window, callback: () => { setImmediate(() => resolve(false)) } })
    })
  })
  ipcMain.handle(IPC.sessionAnalysisOpen, (event, id: unknown, entityKey: unknown, text: unknown) => {
    const source = senderWindow(event)
    const selected = asString(text)
    if (!source || (source !== getWindow('conversation') && source !== getWindow('summon'))) return
    if (!asString(id) || !asString(entityKey) || !selected.trim()) return
    return openSelectionAnalysis(source, asString(id), asString(entityKey), selected)
  })
  ipcMain.handle(IPC.sessionAnalysisClose, (event, id: unknown) => closeSelectionAnalysis(senderWindow(event), asString(id)))
  ipcMain.handle(IPC.sessionAnalysisText, (event) => getSelectionAnalysis(senderWindow(event))?.text ?? null)
  const analyses = new WeakSet<Electron.WebContents>()
  ipcMain.handle(IPC.sessionAnalyze, async (event, question: unknown) => {
    const selection = getSelectionAnalysis(senderWindow(event))
    const prompt = asString(question)
    if (!selection || !prompt.trim()) throw new Error('缺少选区或分析问题')
    const sender = event.sender
    if (analyses.has(sender)) throw new Error('分析请求已存在')
    const controller = new AbortController()
    analyses.add(sender)
    const cancel = (): void => controller.abort()
    sender.once('destroyed', cancel)
    sender.once('render-process-gone', cancel)
    const timeout = setTimeout(cancel, 120_000)
    try {
      return await analyzeSelection(selection.entityKey, selection.text, controller.signal, prompt)
    } finally {
      clearTimeout(timeout)
      sender.removeListener('destroyed', cancel)
      sender.removeListener('render-process-gone', cancel)
      analyses.delete(sender)
    }
  })
  ipcMain.handle(IPC.sessionTrace, (_event, entityKey: unknown) =>
    readSessionTrace(asString(entityKey) || 'agent'),
  )
  ipcMain.handle(IPC.sessionLogs, (_event, entityKey: unknown, limit: unknown) =>
    readSessionLogs(
      asString(entityKey) || 'agent',
      typeof limit === 'number' && limit > 0 ? limit : undefined,
    ),
  )
  ipcMain.handle(IPC.sessionList, () => listSessions())
  ipcMain.handle(IPC.sessionAgentHistory, () => listAgentHistory())
  ipcMain.handle(IPC.sessionAgentRestore, (_event, sessionId: unknown) => restoreAgentHistory(asString(sessionId)))
  ipcMain.handle(IPC.botsPrepare, (_event, botId: string, title: string) => prepareBotExecution(String(botId), String(title)))
  ipcMain.handle(IPC.tasksList, () => listTasks())
  ipcMain.handle(IPC.tasksDelete, (_event, taskId: string) => deleteTask(String(taskId)))
  ipcMain.handle(IPC.tasksOpen, async (_event, taskId: string) => {
    const task = (await listTasks()).find(item => item.id === taskId)
    if (!task) throw new Error('任务不存在')
    broadcast(IPC.agentEvent, { type: 'task.open', payload: { entity: { kind: 'bot', id: task.botId, taskId: task.id } } })
  })
  ipcMain.handle(IPC.sessionClear, (_event, entityKey: unknown) =>
    clearEntitySession(asString(entityKey) || 'agent'),
  )

  ipcMain.handle(IPC.memoryList, (_event, kind: unknown) =>
    listMemories(typeof kind === 'string' ? (kind as MemoryKind) : undefined),
  )
  ipcMain.handle(IPC.memoryRemember, async (_event, input: unknown) => {
    const value = (input ?? {}) as Record<string, unknown>
    const result = await rememberMemory({
      content: asString(value.content),
      kind: asString(value.kind) as MemoryKind,
      ...(typeof value.sourceSegment === 'string' ? { sourceSegment: value.sourceSegment } : {}),
      ...(typeof value.supersedes === 'string' ? { supersedes: value.supersedes } : {}),
    })
    return result.item
  })
  ipcMain.handle(IPC.memoryUpdate, (_event, id: unknown, patch: unknown) =>
    updateMemoryItem(asString(id), (patch ?? {}) as Partial<MemoryInput>),
  )
  ipcMain.handle(IPC.memoryDelete, (_event, id: unknown) => forgetMemory(asString(id)))
  // 记忆页「清空全部记忆」：物理删除所有条目；下一轮对话按前缀签名自动重建 system
  ipcMain.handle(IPC.memoryClear, () => clearMemories())

  ipcMain.handle(IPC.attachmentsReadClipboard, () => readClipboardAttachment())
  ipcMain.handle(IPC.attachmentsReadText, () => readClipboardText())
  ipcMain.handle(
    IPC.attachmentsPersist,
    (_event, entityKey: unknown, items: PersistAttachmentInput[]) => {
      if (!Array.isArray(items)) return []
      return persistAttachments(asString(entityKey) || 'agent', items)
    },
  )
  ipcMain.handle(IPC.attachmentsThumbnail, (_event, entityKey: unknown, localPath: unknown) =>
    readAttachmentThumbnail(asString(entityKey) || 'agent', asString(localPath)),
  )
  ipcMain.handle(IPC.attachmentsContent, (_event, entityKey: unknown, localPath: unknown) =>
    readAttachmentContent(asString(entityKey) || 'agent', asString(localPath)),
  )
  ipcMain.handle(IPC.attachmentsOpenFile, (_event, entityKey: unknown, localPath: unknown) =>
    openAttachmentFile(asString(entityKey) || 'agent', asString(localPath)),
  )
  ipcMain.handle(IPC.attachmentsPickFile, () => pickFile())

  ipcMain.handle(IPC.artifactsList, () => listArtifacts())
  ipcMain.handle(IPC.artifactsAdd, async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('成品数据无效')
    const value = input as { name?: unknown; content?: unknown }
    if (typeof value.name !== 'string' || typeof value.content !== 'string') {
      throw new Error('成品名称或内容无效')
    }
    return addArtifact({ name: value.name, content: value.content })
  })
  ipcMain.handle(IPC.artifactsOpen, (_event, name: unknown) => openArtifact(asString(name)))
  ipcMain.handle(IPC.artifactsDelete, (_event, name: unknown) => deleteArtifact(asString(name)))
  ipcMain.handle(IPC.artifactsOpenDirectory, () => openArtifactsDirectory())

  ipcMain.handle(IPC.modelsList, (_event, profile: unknown) => {
    if (!profile || typeof profile !== 'object') throw new Error('配置无效')
    return fetchModels(profile as AppSettings['profiles'][number])
  })

  ipcMain.handle(IPC.tokenUsageStats, () => loadTokenUsageSnapshot())

  ipcMain.handle(IPC.browserStatus, () => getBrowserStatus())
  ipcMain.handle(IPC.browserOpen, () => openBrowser())

  ipcMain.handle(IPC.botsList, () => listBotCards())
  ipcMain.handle(IPC.botsWelcome, (_event, botId: unknown) => readBotWelcome(asString(botId)))
  ipcMain.handle(IPC.botsDelete, (_event, botId: unknown) => deleteUserBot(asString(botId)))
  ipcMain.handle(IPC.botsRulesRead, (_event, botId: unknown) => readBotRules(asString(botId)))
  ipcMain.handle(IPC.botsRulesSave, (_event, botId: unknown, content: unknown) =>
    saveBotRules(asString(botId), asString(content)))
  ipcMain.handle(IPC.botsRulesReset, (_event, botId: unknown) => resetBotRules(asString(botId)))

  ipcMain.handle(IPC.panelAppsList, () => APP_REGISTRY.map(({ id, name }) => ({ id, name })))
  ipcMain.handle(IPC.panelRecentGet, () => loadPanelRecentItems())
  ipcMain.handle(IPC.panelRecentRecord, (_event, kind: unknown, id: unknown) => {
    if ((kind !== 'apps' && kind !== 'bots') || typeof id !== 'string' || !id.trim()) {
      return loadPanelRecentItems()
    }
    return recordPanelRecentItem(kind, id.trim())
  })

  // 密码库操作共用队列，避免写盘期间锁定或并发编辑造成状态与文件不一致。
  onVaultLocked(() => broadcast(IPC.vaultLocked, null))
  let vaultQueue = Promise.resolve<unknown>(undefined)
  const vaultHandle = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void => {
    ipcMain.handle(channel, (event, ...args) => {
      const pending = vaultQueue.then(() => handler(event, ...args))
      vaultQueue = pending.catch(() => undefined)
      return pending
    })
  }
  vaultHandle(IPC.vaultStatus, () => vaultStatus())
  vaultHandle(IPC.vaultSetActive, (event, active: unknown) => {
    if (active === true && senderWindow(event)?.isVisible()) cancelVaultAutoLock()
    else scheduleVaultAutoLock()
  })
  vaultHandle(IPC.vaultSetup, async (_event, pin: unknown) => {
    const value = asString(pin)
    if (!value) throw new Error('主密码不能为空')
    await setupVault(value)
    return vaultStatus()
  })
  vaultHandle(IPC.vaultUnlock, (_event, pin: unknown) => unlockVault(asString(pin)))
  vaultHandle(IPC.vaultLock, () => {
    lockVault()
    return vaultStatus()
  })
  vaultHandle(IPC.vaultList, () => listEntries())
  vaultHandle(IPC.vaultCopy, (_event, id: unknown) => {
    clipboard.writeText(entryContent(asString(id)))
  })
  vaultHandle(
    IPC.vaultAdd,
    (
      _event,
      input: { title?: unknown; content?: unknown },
    ) =>
      addEntry({
        title: asString(input?.title),
        content: asString(input?.content),
      }),
  )
  vaultHandle(IPC.vaultUpdate, (_event, entry: VaultEntry) => {
    if (!entry || typeof entry !== 'object' || !asString(entry.id)) throw new Error('无效的密码条目')
    return updateEntry({
      id: asString(entry.id), title: asString(entry.title), content: asString(entry.content),
      createdAt: asString(entry.createdAt),
    })
  })
  vaultHandle(IPC.vaultRemove, (_event, id: unknown) => removeEntry(asString(id)))

  ipcMain.handle(IPC.todosList, () => loadTodos())
  ipcMain.handle(IPC.todosAdd, (_event, draft: unknown, completed: unknown) =>
    addTodo(parseTodoDraft(draft), completed === true),
  )
  ipcMain.handle(IPC.todosToggle, (_event, id: unknown) => toggleTodo(asString(id)))
  ipcMain.handle(IPC.todosToggleImportant, (_event, id: unknown) =>
    toggleTodoImportant(asString(id)),
  )
  ipcMain.handle(IPC.todosUpdate, (_event, id: unknown, patch: unknown) =>
    updateTodo(asString(id), parseTodoDraft(patch)),
  )
  ipcMain.handle(IPC.todosRemove, (_event, id: unknown) => removeTodo(asString(id)))

  ipcMain.handle(IPC.undoLast, () => undoLast())

  ipcMain.handle(IPC.prefsGetPersonality, () => loadPersonality())
  ipcMain.handle(IPC.prefsSavePersonality, async (_event, name: unknown) => {
    const value = asString(name)
    await savePersonality(value)
    return value
  })
  ipcMain.handle(IPC.prefsResolvePersonality, (_event, input: unknown) =>
    resolvePersonality(asString(input)),
  )
  ipcMain.handle(IPC.prefsGetMenuTheme, () => loadMenuTheme())
  ipcMain.handle(IPC.prefsSaveMenuTheme, async (_event, dark: unknown) => {
    const theme = await saveMenuTheme(dark === true)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.prefsMenuThemeChanged, theme)
    }
    return theme
  })
  ipcMain.handle(IPC.prefsGetStartupAnimation, () => loadStartupAnimation())
  ipcMain.handle(IPC.prefsSaveStartupAnimation, (_event, animation: unknown) =>
    saveStartupAnimation(animation),
  )
  ipcMain.handle(IPC.prefsGetMenuLayout, () => loadMenuLayout())
  ipcMain.handle(IPC.prefsGetUiSettings, () => loadUiSettings())
  ipcMain.handle(IPC.prefsSaveContactOrder, (_event, order: unknown) => saveContactOrder(order))
  ipcMain.handle(IPC.prefsSaveMenuLayout, (_event, layout: unknown) => saveMenuLayout(layout))

  // 唤出卡只接受自身窗口的调用，避免其他渲染窗口误改卡片几何/可见性
  ipcMain.handle(IPC.summonResize, (event, height: number) => {
    if (senderWindow(event) === getWindow('summon')) resizeSummon(height)
  })
  ipcMain.handle(IPC.summonHide, event => {
    if (senderWindow(event) === getWindow('conversation')) hideConversation()
    else if (senderWindow(event) === getWindow('summon')) hideSummon()
  })
  ipcMain.handle(IPC.summonHelp, (event, open) => {
    if (senderWindow(event) === getWindow('summon')) setSummonHelp(open === true)
  })
  ipcMain.handle(IPC.summonSetMousePassthrough, (event, ignore) => {
    if (senderWindow(event) === getWindow('summon')) setSummonMousePassthrough(ignore === true)
  })
  ipcMain.handle(IPC.conversationOpen, event => {
    if (senderWindow(event) === getWindow('summon')) showConversation()
  })
  ipcMain.handle(IPC.conversationToggle, event => {
    if (senderWindow(event) === getWindow('summon')) toggleConversationFromSummon()
  })
  ipcMain.handle(IPC.summonSyncWindowVisibility, event => {
    const dock = getWindow('summon')
    if (!dock || senderWindow(event) !== dock) return
    dock.webContents.send(IPC.conversationVisible, getWindow('conversation')?.isVisible() ?? false)
    dock.webContents.send(IPC.sidePanelVisibilityChanged, getWindow('sidePanel')?.isVisible() ?? false)
  })
  ipcMain.handle(IPC.conversationMove, async (event, position: unknown) => {
    if (senderWindow(event) !== getWindow('conversation')) return
    if (position !== 'left' && position !== 'center' && position !== 'right') return
    moveConversation(position)
    await saveConversationPosition(position)
  })
  // 仅允许两个聊天窗口互发，隐藏时停止传输展示快照。
  ipcMain.handle(IPC.conversationBridge, (event, value) => {
    const sender = senderWindow(event)
    const dock = getWindow('summon')
    const card = getWindow('conversation')
    if (!sender || !dock || !card) return false
    if (sender === card && value === 'ready' && !card.isVisible()) return false
    if (sender === dock && card.isVisible()) card.webContents.send(IPC.conversationBridge, value)
    else if (sender === card) dock.webContents.send(IPC.conversationBridge, value)
    else return false
    return true
  })
  ipcMain.handle(IPC.summonSetPinned, (event, pinned: unknown) => {
    if (senderWindow(event) !== getWindow('summon')) return false
    return setSummonPinned(pinned === true)
  })
  ipcMain.handle(IPC.summonGetPinned, (event) => {
    if (senderWindow(event) !== getWindow('summon')) return false
    return getSummonPinned()
  })
  ipcMain.handle(IPC.summonGetMetrics, (event) => {
    if (senderWindow(event) !== getWindow('summon')) return null
    event.sender.send(IPC.conversationVisible, Boolean(getWindow('conversation')?.isVisible()))
    return getSummonMetrics()
  })

  ipcMain.handle(IPC.windowPlace, (event, bounds: WindowBounds) => {
    const window = senderWindow(event)
    if (window) placeWindow(window, bounds)
  })
  ipcMain.handle(IPC.windowShow, (event) => {
    senderWindow(event)?.show()
  })
  ipcMain.handle(IPC.windowHide, (event) => {
    senderWindow(event)?.hide()
  })
  ipcMain.handle(IPC.windowMinimize, (event) => {
    senderWindow(event)?.minimize()
  })
  ipcMain.handle(IPC.windowToggleMaximize, (event) => {
    const window = senderWindow(event)
    if (!window) return false
    // 透明窗口在副屏最大化后原生 isMaximized() 不可靠，统一交给 manager 判定
    return toggleWindowMaximized(window)
  })
  ipcMain.handle(IPC.windowClose, (event) => {
    senderWindow(event)?.close()
  })

  ipcMain.on(IPC.shellOpenExternal, (_event, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
  })
}
