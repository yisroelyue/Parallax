import { app, BrowserWindow, powerMonitor, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { WindowBounds, WindowName } from '../../shared/types'
import type { DesktopNotification } from '../../shared/notification'
import { IPC } from '../../shared/channels'
import {
  SUMMON_EXPANDED_TOP_OFFSET,
  SUMMON_CONVERSATION_WIDTH_RATIO,
  SUMMON_PADDING_X,
  type ConversationPosition,
} from '../../shared/summon'
import { APP_REGISTRY } from '../apps/registry'
import { ipcNamespaceArguments } from '../apps/types'
import { focusHandle, foregroundHandle } from '../agent-runtime/tools/desktop/native/windows'
import { lockVault, scheduleVaultAutoLock } from '../services/vault'

const windows = new Map<WindowName, BrowserWindow>()
let notificationCount = 0
const readyWindows = new WeakSet<BrowserWindow>()
const pendingShow = new WeakSet<BrowserWindow>()
let appQuitting = false

/** before-quit 时调用，允许常驻窗口真正关闭。 */
export function markAppQuitting(): void {
  appQuitting = true
}

const PAGE_BY_NAME: Record<WindowName, string> = {
  conversation: 'conversation',
  sidePanel: 'sidePanel',
  notification: 'notification',
  notificationContent: 'notificationContent',
  selectionAnalysis: 'selectionAnalysis',
}

const isDevelopment = Boolean(process.env.ELECTRON_RENDERER_URL)
const windowIcon = join(
  app.isPackaged ? process.resourcesPath : app.getAppPath(),
  'assets',
  'logo.ico',
)

function loadRenderer(window: BrowserWindow, name: WindowName): Promise<void> {
  const page = PAGE_BY_NAME[name]
  if (isDevelopment) {
    return window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}.html`)
  } else {
    return window.loadFile(join(__dirname, `../renderer/${page}.html`))
  }
}

function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // 通用 invoke 的命名空间白名单：全局通道前缀 + 全部已注册应用 id
    additionalArguments: ipcNamespaceArguments(APP_REGISTRY.map((module) => module.id)),
  }
}

/**
 * 判断窗口是否已最大化。
 * 透明无边框窗口在副屏（跨 DPI）最大化后，Windows 不会让 Electron 的
 * `isMaximized()` 变成 true，只能拿 bounds 和所在显示器的工作区比对。
 */
export function isWindowMaximized(window: BrowserWindow): boolean {
  if (window.isDestroyed()) return false
  // 普通无边框窗口优先使用 Electron 原生状态；保留 bounds 判断兼容副屏 DPI 下
  // Windows 没有正确更新原生最大化标记的情况。
  if (window.isMaximized()) return true
  const bounds = window.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  // DPI 换算会带来 1~2px 取整误差
  const tolerance = 2
  return (
    Math.abs(bounds.x - area.x) <= tolerance &&
    Math.abs(bounds.y - area.y) <= tolerance &&
    Math.abs(bounds.width - area.width) <= tolerance &&
    Math.abs(bounds.height - area.height) <= tolerance
  )
}

function notifyMaximizedState(window: BrowserWindow, maximized: boolean): void {
  if (!window.isDestroyed()) {
    window.webContents.send(IPC.windowMaximizedChanged, maximized)
  }
}

/** 最大化前的几何：副屏最大化的原生状态不可靠，还原时靠它恢复。 */
const restoreRects = new WeakMap<BrowserWindow, Rectangle>()

/** 切换最大化/还原，返回切换后的真实状态。子应用窗口与卡片窗口共用。 */
export function toggleWindowMaximized(window: BrowserWindow): boolean {
  if (isWindowMaximized(window)) {
    const restore = restoreRects.get(window)
    restoreRects.delete(window)
    // 原生状态没标记最大化时 unmaximize() 是空操作，必须再 setBounds 回原几何
    window.unmaximize()
    if (restore) window.setBounds(restore)
  } else {
    restoreRects.set(window, window.getBounds())
    window.maximize()
  }
  const maximized = isWindowMaximized(window)
  notifyMaximizedState(window, maximized)
  return maximized
}

function boundsToRectangle(bounds: WindowBounds): Rectangle {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  }
}

export function getWindow(name: WindowName): BrowserWindow | null {
  return windows.get(name) ?? null
}

let selectionAnalysis: {
  window: BrowserWindow
  source: BrowserWindow
  id: string
  entityKey: string
  text: string
} | undefined

export function getSelectionAnalysis(window: BrowserWindow | null): { entityKey: string; text: string } | null {
  if (!selectionAnalysis || selectionAnalysis.window !== window) return null
  return { entityKey: selectionAnalysis.entityKey, text: selectionAnalysis.text }
}

export function closeSelectionAnalysis(source: BrowserWindow | null, id: string): void {
  if (selectionAnalysis?.source === source && selectionAnalysis.id === id) selectionAnalysis.window.destroy()
}

/** 分析窗口贴近对话旁较宽的一侧，并保持在当前显示器的工作区内。 */
export async function openSelectionAnalysis(source: BrowserWindow, id: string, entityKey: string, text: string): Promise<void> {
  const sourceBounds = source.getBounds()
  const area = screen.getDisplayMatching(sourceBounds).workArea
  const gap = 12
  const left = sourceBounds.x - area.x - gap
  const right = area.x + area.width - sourceBounds.x - sourceBounds.width - gap
  const useRight = right >= left
  const minWidth = Math.min(360, area.width)
  const width = Math.min(540, area.width, Math.max(minWidth, left, right))
  const height = Math.min(640, area.height)
  const x = useRight ? sourceBounds.x + sourceBounds.width + gap : sourceBounds.x - gap - width
  const y = sourceBounds.y + Math.round((sourceBounds.height - height) / 2)
  const popupBounds = {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width,
    height,
  }
  const window = new BrowserWindow({
    ...popupBounds,
    minWidth,
    minHeight: Math.min(280, area.height),
    show: false,
    frame: false,
    title: '分析选中内容',
    icon: windowIcon,
    webPreferences: baseWebPreferences(),
  })
  window.removeMenu()
  const previous = selectionAnalysis?.window
  selectionAnalysis = { window, source, id, entityKey, text }
  windows.set('selectionAnalysis', window)
  const closeWithSource = (): void => window.destroy()
  source.once('closed', closeWithSource)
  window.once('closed', () => {
    source.removeListener('closed', closeWithSource)
    if (selectionAnalysis?.window === window) {
      selectionAnalysis = undefined
      windows.delete('selectionAnalysis')
    }
  })
  previous?.destroy()
  try {
    await loadRenderer(window, 'selectionAnalysis')
    if (selectionAnalysis?.window !== window || window.isDestroyed()) return
    if (!sameBounds(window.getBounds(), popupBounds)) window.setBounds(popupBounds)
    window.show()
  } catch (error) {
    if (window.isDestroyed()) return
    window.destroy()
    throw error
  }
}

/** 正文快照独立于通知队列，卡片移除后仍可阅读。 */
const notificationContents = new WeakMap<BrowserWindow, DesktopNotification>()

export function getNotificationContent(window: BrowserWindow | null): DesktopNotification | null {
  return window ? notificationContents.get(window) ?? null : null
}

/** 独立阅读窗口；加载成功后才移除通知卡，失败时保留重试入口。 */
export async function openNotificationContent(item: DesktopNotification): Promise<void> {
  const source = getWindow('notification')
  const area = source ? screen.getDisplayMatching(source.getBounds()).workArea : cursorWorkArea()
  const width = Math.min(720, area.width)
  const height = Math.min(640, area.height)
  const window = new BrowserWindow({
    x: area.x + Math.max(0, area.width - width - 16),
    y: area.y + Math.max(0, area.height - height - 16),
    width, height,
    show: false,
    title: item.title,
    frame: false,
    skipTaskbar: false,
    icon: windowIcon,
    webPreferences: baseWebPreferences(),
  })
  notificationContents.set(window, { ...item })
  // 同时只保留一个正文窗口，切换内容时先完成新窗口加载。
  try {
    await loadRenderer(window, 'notificationContent')
    const previous = windows.get('notificationContent')
    windows.set('notificationContent', window)
    window.on('closed', () => {
      if (windows.get('notificationContent') === window) windows.delete('notificationContent')
    })
    previous?.close()
    window.show()
    window.focus()
  } catch (error) {
    window.destroy()
    throw error
  }
}

/** 通知窗口跟随鼠标所在显示器，卡片数量决定高度。 */
export function setNotificationCount(count: number): void {
  const previousCount = notificationCount
  notificationCount = count
  let window = windows.get('notification')
  if (count <= 0) {
    window?.hide()
    return
  }
  const area = cursorWorkArea()
  const width = Math.min(360, area.width)
  const height = Math.min(area.height, count * 106 + 16)
  const bounds = { x: area.x + area.width - width - 16, y: area.y + area.height - height - 16, width, height }
  if (!window || window.isDestroyed()) {
    window = new BrowserWindow({
      ...bounds,
      show: false,
      title: 'Parallax · 通知',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      skipTaskbar: true,
      focusable: true,
      icon: windowIcon,
      webPreferences: { ...baseWebPreferences(), backgroundThrottling: false },
    })
    window.setAlwaysOnTop(true, 'pop-up-menu')
    windows.set('notification', window)
    loadRenderer(window, 'notification')
    const notificationWindow = window
    window.once('ready-to-show', () => {
      if (!notificationWindow.isDestroyed() && windows.get('notification') === notificationWindow && notificationCount > 0) notificationWindow.showInactive()
    })
    window.on('closed', () => windows.delete('notification'))
  } else {
    if (count !== previousCount) window.setBounds(bounds)
    if (!window.isVisible()) window.showInactive()
  }
}

/** 渲染层按实际卡片内容调整通知窗口，避免提问选项被裁切。 */
export function resizeNotification(height: number): void {
  if (!Number.isFinite(height)) return
  const window = windows.get('notification')
  if (!window || window.isDestroyed()) return
  const area = screen.getDisplayMatching(window.getBounds()).workArea
  const nextHeight = Math.min(area.height - 32, Math.max(110, Math.ceil(height)))
  const bounds = window.getBounds()
  if (bounds.height === nextHeight) return
  window.setBounds({ ...bounds, y: area.y + area.height - nextHeight - 16, height: nextHeight })
}

let sidePanelSide: 'left' | 'right' = 'left'
let sidePanelBlurTimer: ReturnType<typeof setTimeout> | null = null

/** 资料窗口内容区最小宽度与占工作区宽度比例。 */
const SIDE_PANEL_MIN_CONTENT_WIDTH = 360
const SIDE_PANEL_WIDTH_RATIO = 0.25
/** 导航栏宽度，与 SidePanelApp.vue 中 .side-nav 的 width 保持一致。 */
const SIDE_PANEL_NAV_WIDTH = 56

/** 资料窗口以所在显示器工作区为基准，铺满工作区高度。 */
function sidePanelBounds(area: Rectangle, side: 'left' | 'right'): Rectangle {
  // 补上导航栏宽度，保留内容区的可用空间。
  const width = Math.min(
    area.width,
    Math.max(SIDE_PANEL_MIN_CONTENT_WIDTH, Math.round(area.width * SIDE_PANEL_WIDTH_RATIO)) + SIDE_PANEL_NAV_WIDTH,
  )
  return {
    x: side === 'left' ? area.x : area.x + area.width - width,
    y: area.y,
    width,
    height: area.height,
  }
}

function sidePanelArea(): Rectangle {
  const conversation = windows.get('conversation')
  return conversation && !conversation.isDestroyed()
    ? screen.getDisplayMatching(conversation.getBounds()).workArea
    : cursorWorkArea()
}

/** 预创建资料窗口，隐藏时保留已加载页面，避免快捷键唤出时重新加载。 */
function createSidePanelWindow(area: Rectangle): BrowserWindow {
  const existing = windows.get('sidePanel')
  if (existing && !existing.isDestroyed()) return existing
  const window = new BrowserWindow({
    ...sidePanelBounds(area, sidePanelSide),
    show: false,
    title: 'Parallax · 资料',
    frame: false,
    skipTaskbar: true,
    thickFrame: false,
    hasShadow: false,
    icon: windowIcon,
    minWidth: SIDE_PANEL_MIN_CONTENT_WIDTH + SIDE_PANEL_NAV_WIDTH,
    minHeight: 400,
    webPreferences: { ...baseWebPreferences(), backgroundThrottling: false },
  })
  windows.set('sidePanel', window)
  // 休眠恢复后合成画面可能失效，重绘时保留当前页面和草稿。
  const repaint = (): void => {
    if (!window.isDestroyed() && window.isVisible()) window.webContents.invalidate()
  }
  powerMonitor.on('resume', repaint)
  window.webContents.on('render-process-gone', (_event, details) => {
    if (appQuitting || window.isDestroyed()) return
    console.error('资料窗口渲染进程已退出', details.reason, details.exitCode)
    // 走正常关闭清理，下次打开时重新创建，避免反复崩溃时循环重启。
    window.destroy()
  })
  void loadRenderer(window, 'sidePanel').catch((error) => {
    if (appQuitting || window.isDestroyed()) return
    console.error('资料窗口加载失败', error)
    window.destroy()
  })
  // 资料窗口单独处理失焦。
  window.on('blur', () => {
    scheduleSidePanelBlurHide()
  })
  window.on('closed', () => {
    powerMonitor.removeListener('resume', repaint)
    windows.delete('sidePanel')
    if (sidePanelBlurTimer) clearTimeout(sidePanelBlurTimer)
    sidePanelBlurTimer = null
    void lockVault()
  })
  return window
}

/** 资料窗口短暂失焦后重新聚焦则保留，不影响常驻输入条。 */
function scheduleSidePanelBlurHide(): void {
  if (sidePanelBlurTimer) clearTimeout(sidePanelBlurTimer)
  sidePanelBlurTimer = setTimeout(() => {
    sidePanelBlurTimer = null
    const window = windows.get('sidePanel')
    if (!window || window.isDestroyed() || !window.isVisible() || window.isFocused()) return
    if (window.webContents.isDevToolsOpened()) return
    closeSidePanel()
  }, 120)
}

/** 独立资料窗口：复用页面，主动显示并聚焦。 */
export async function openSidePanel(page?: string): Promise<void> {
  const area = sidePanelArea()
  const window = createSidePanelWindow(area)
  const bounds = sidePanelBounds(area, sidePanelSide)
  if (!sameBounds(window.getBounds(), bounds)) window.setBounds(bounds)
  const target = window
  pendingShow.add(target)
  const reveal = (): void => {
    if (target.isDestroyed() || !pendingShow.has(target)) return
    pendingShow.delete(target)
    if (page) target.webContents.send(IPC.sidePanelNavigate, page)
    target.webContents.send(IPC.sidePanelVisibilityChanged, true)
    target.show()
    target.focus()
    target.webContents.invalidate()
  }
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', reveal)
  else reveal()
}

/** 再次触发时隐藏，首次加载期间也可取消唤出。 */
export function toggleSidePanel(): void {
  const window = windows.get('sidePanel')
  if (window && !window.isDestroyed() && (window.isVisible() || pendingShow.has(window))) {
    closeSidePanel()
  } else {
    void openSidePanel()
  }
}

export function closeSidePanel(): void {
  if (sidePanelBlurTimer) clearTimeout(sidePanelBlurTimer)
  sidePanelBlurTimer = null
  const window = windows.get('sidePanel')
  if (!window || window.isDestroyed()) return
  pendingShow.delete(window)
  if (!window.isVisible()) return
  // 保留当前页面与未保存草稿，密码本到期锁定时再通知渲染层清除。
  window.webContents.send(IPC.sidePanelVisibilityChanged, false)
  window.hide()
  scheduleVaultAutoLock()
}

export function positionSidePanel(side: 'left' | 'right'): void {
  sidePanelSide = side
  const window = windows.get('sidePanel')
  if (window && !window.isDestroyed()) window.setBounds(sidePanelBounds(sidePanelArea(), side))
}

/** 启动时仅预加载资料窗口，不监听鼠标位置。 */
export function prepareSidePanel(side: 'left' | 'right'): void {
  sidePanelSide = side
  createSidePanelWindow(cursorWorkArea())
}

function cursorWorkArea(): Rectangle {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
}

/** 几何是否已经一致（1px 内视为一致，避免 DPI 取整造成反复 setBounds）。 */
function sameBounds(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1
}


/** 对话窗口首次打开时创建，隐藏时保留页面。 */
let conversationWanted = false
let previousApp: string | null = null
let conversationRevealTimer: ReturnType<typeof setTimeout> | null = null
/** 位置菜单选中的对齐方式，跨重启持久化。 */
let conversationPosition: ConversationPosition = 'center'

/** 启动时恢复上次保存的对话卡位置。 */
export function prepareConversationPosition(position: ConversationPosition): void {
  conversationPosition = position
}

/** 在给定工作区内按位置菜单水平对齐。 */
function conversationAlignedX(area: Rectangle, width: number, position: ConversationPosition): number {
  const available = Math.max(0, area.width - width)
  const offset = position === 'left' ? 0 : position === 'center' ? Math.round(available / 2) : available
  return area.x + offset
}

function cancelConversationReveal(): void {
  if (conversationRevealTimer === null) return
  clearTimeout(conversationRevealTimer)
  conversationRevealTimer = null
}

export function hideConversation(restore = false): void {
  conversationWanted = false
  cancelConversationReveal()
  const win = windows.get('conversation')
  const focused = win?.isFocused()
  win?.hide()
  win?.webContents.send(IPC.conversationHidden)
  if (restore && focused && previousApp) {
    try { focusHandle(previousApp) } catch { /* 原应用可能已退出 */ }
  }
  previousApp = null
}

let conversationRendererReady = false
const conversationMessages: Array<{ channel: string; payload: unknown }> = []

/** 隐藏预加载，保留输入草稿并持续接收会话事件。 */
export function prepareConversation(): BrowserWindow {
  const existing = windows.get('conversation')
  if (existing) return existing
  const area = cursorWorkArea()
  const display = screen.getDisplayMatching(area)
  const width = Math.min(area.width, Math.round(display.bounds.width * SUMMON_CONVERSATION_WIDTH_RATIO) + 2 * SUMMON_PADDING_X)
  const topOffset = Math.min(SUMMON_EXPANDED_TOP_OFFSET, area.height - 1)
  const height = area.height - topOffset
  const card = new BrowserWindow({
    x: conversationAlignedX(area, width, conversationPosition), y: area.y + topOffset,
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    thickFrame: false, resizable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, icon: windowIcon,
    webPreferences: baseWebPreferences(),
  })
  windows.set('conversation', card)
  card.on('close', event => {
    if (!appQuitting) { event.preventDefault(); hideConversation() }
  })
  card.on('closed', () => {
    cancelConversationReveal()
    windows.delete('conversation')
    conversationWanted = false
    conversationRendererReady = false
    conversationMessages.length = 0
  })
  card.webContents.on('render-process-gone', () => { if (!card.isDestroyed()) card.destroy() })
  card.once('ready-to-show', () => {
    readyWindows.add(card)
    if (conversationWanted) showConversation()
  })
  void loadRenderer(card, 'conversation').catch(() => { if (!card.isDestroyed()) card.destroy() })
  return card
}

/** 等输入框和会话监听准备好，再交付首次唤起时排队的操作。 */
export function markConversationReady(window: BrowserWindow): void {
  if (window !== windows.get('conversation')) return
  conversationRendererReady = true
  for (const { channel, payload } of conversationMessages.splice(0)) window.webContents.send(channel, payload)
}

export function sendToConversation(channel: string, payload: unknown): void {
  showConversation()
  const window = windows.get('conversation')
  if (window && conversationRendererReady) window.webContents.send(channel, payload)
  else conversationMessages.push({ channel, payload })
}

export function showConversation(): void {
  const win = prepareConversation()
  if ((!conversationWanted || !win.isFocused()) && process.platform === 'win32') {
    try { previousApp = foregroundHandle() } catch { previousApp = null }
  }
  conversationWanted = true
  if (!readyWindows.has(win)) return
  if (!win.isVisible()) {
    // 先透明显示，给 Windows 留出合成首帧的时间。
    const deferReveal = process.platform === 'win32'
    if (deferReveal) win.setOpacity(0)
    win.show()
    if (deferReveal) {
      conversationRevealTimer = setTimeout(() => {
        conversationRevealTimer = null
        if (!win.isDestroyed() && win.isVisible()) win.setOpacity(1)
      }, 32)
    }
  }
  if (!win.isFocused()) win.focus()
  win.webContents.send(IPC.conversationFocusInput)
}

export function toggleConversation(): void {
  const win = windows.get('conversation')
  // 未聚焦的普通窗口可能已被遮挡，快捷键应先唤回前台，再次按下才收起。
  if (conversationWanted && win && (!win.isVisible() || win.isFocused())) hideConversation(true)
  else showConversation()
}

/** 在对话卡当前所在的显示器内横向对齐，保留垂直位置。 */
export function moveConversation(position: ConversationPosition): void {
  conversationPosition = position
  const win = windows.get('conversation')
  if (!win?.isVisible()) return
  const bounds = win.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const x = conversationAlignedX(area, bounds.width, position)
  if (x !== bounds.x) win.setBounds({ ...bounds, x })
}

export function placeWindow(window: BrowserWindow, bounds: WindowBounds): void {
  window.setBounds(boundsToRectangle(bounds))
}

export function broadcast(channel: string, payload: unknown): void {
  for (const window of windows.values()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

export function allWindows(): BrowserWindow[] {
  return [...windows.values()].filter((window) => !window.isDestroyed())
}
