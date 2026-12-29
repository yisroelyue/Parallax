import { app, BrowserWindow, screen, WebContentsView, type Rectangle, type WebContents } from 'electron'
import { join } from 'node:path'
import type { WindowBounds, WindowName } from '../../shared/types'
import type { DesktopNotification } from '../../shared/notification'
import { IPC } from '../../shared/channels'
import {
  SUMMON_EXPANDED_TOP_OFFSET,
  SUMMON_CONVERSATION_WIDTH_RATIO,
  SUMMON_PADDING_X,
  type SidePanelSide,
  type SidePanelState,
} from '../../shared/summon'
import { APP_REGISTRY } from '../apps/registry'
import { ipcNamespaceArguments } from '../apps/types'
import { focusHandle, foregroundHandle } from '../agent-runtime/tools/desktop/native/windows'
import { lockVault, scheduleVaultAutoLock } from '../services/vault'

const windows = new Map<WindowName, BrowserWindow>()
let notificationCount = 0
const readyWindows = new WeakSet<BrowserWindow>()
let appQuitting = false

/** before-quit 时调用，允许常驻窗口真正关闭。 */
export function markAppQuitting(): void {
  appQuitting = true
}

/** 可加载的渲染页；资料卡是对话窗口内的子视图，不单独占一个窗口名。 */
type RendererPage = WindowName | 'sidePanel'

const isDevelopment = Boolean(process.env.ELECTRON_RENDERER_URL)
const windowIcon = join(
  app.isPackaged ? process.resourcesPath : app.getAppPath(),
  'assets',
  'logo.ico',
)

/** BrowserWindow 与 WebContents 都实现 loadURL/loadFile，共用同一入口加载逻辑。 */
interface PageTarget {
  loadURL(url: string): Promise<void>
  loadFile(file: string): Promise<void>
}

function loadRenderer(target: PageTarget, page: RendererPage): Promise<void> {
  if (isDevelopment) {
    return target.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}.html`)
  } else {
    return target.loadFile(join(__dirname, `../renderer/${page}.html`))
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

/**
 * 资料卡是吸附在对话卡一侧的 WebContentsView 子视图，与对话卡共用同一个透明窗口：
 * 拖动、显隐与焦点都由同一个原生窗口承担，两个页面天然同步移动，不存在双窗口跟随的相位差。
 * 展开/收起只向资料卡一侧加宽或缩回窗口，对话卡在屏幕上的位置保持不变。
 */
let sidePanelSide: SidePanelSide = 'right'
let sidePanelExpanded = false
/** 对话卡卡片（不含透明留白）的宽度，创建窗口后固定。 */
let conversationCardWidth = 0
/** 资料卡卡片宽度（含导航栏），随对话窗口所在工作区固定。 */
let conversationPanelWidth = 0
/** 资料卡子视图；随对话窗口创建预加载，销毁后按需重建。 */
let sidePanelView: WebContentsView | null = null
let sidePanelLoaded = false
/** 全屏：窗口铺满当前显示器工作区并强制展开资料卡；退出时恢复进入前的窗口基准几何，资料卡保持展开。 */
let conversationFullscreen = false
let fullscreenArea: Rectangle | null = null
let restoreBaseBounds: Rectangle | null = null
/**
 * 从全屏开始拖动：系统移动事件按全屏尺寸给出目标位置，
 * 这里取消全屏并改为按光标偏移拖动恢复后的窗口。
 */
let fullscreenDrag: {
  originX: number
  originY: number
  originWidth: number
  originHeight: number
  start: Rectangle
} | null = null

/** 资料卡内容区最小宽度、占工作区宽度比例与导航栏宽度。 */
const SIDE_PANEL_MIN_CONTENT_WIDTH = 360
const SIDE_PANEL_WIDTH_RATIO = 0.25
/** 导航栏宽度，与 SidePanelApp.vue 中 .side-nav 的 width 保持一致。 */
const SIDE_PANEL_NAV_WIDTH = 56

function baseSidePanelWidth(area: Rectangle): number {
  return Math.max(SIDE_PANEL_MIN_CONTENT_WIDTH, Math.round(area.width * SIDE_PANEL_WIDTH_RATIO)) + SIDE_PANEL_NAV_WIDTH
}

/** 资料卡宽度不超过对话卡之外的工作区剩余空间，避免组合超出屏幕。 */
function sidePanelWidthFor(area: Rectangle, cardWidth: number): number {
  const base = baseSidePanelWidth(area)
  if (cardWidth <= 0) return base
  const available = area.width - cardWidth - 2 * SUMMON_PADDING_X
  return Math.min(base, Math.max(0, available))
}

let conversationRevealTimer: ReturnType<typeof setTimeout> | null = null
/** 对话窗口逻辑可见状态；Windows 上窗口可能保持 visible 但 opacity 为 0。 */
let conversationVisible = false

export function getSidePanelState(): SidePanelState {
  const win = windows.get('conversation')
  return {
    expanded: sidePanelExpanded,
    side: sidePanelSide,
    conversationVisible: Boolean(win && !win.isDestroyed() && conversationVisible),
    fullscreen: conversationFullscreen,
    cardWidth: currentCardWidth(),
    panelWidth: conversationPanelWidth,
  }
}

/** 当前对话卡宽度：全屏时撑满工作区中资料卡以外的空间（无四周留白），平时固定为创建时的宽度。 */
function currentCardWidth(): number {
  if (conversationFullscreen && fullscreenArea) {
    return Math.max(0, fullscreenArea.width - conversationPanelWidth)
  }
  return conversationCardWidth
}

/** 资料卡子视图的 webContents；视图未创建或已销毁时返回 null。 */
export function getSidePanelWebContents(): WebContents | null {
  const view = sidePanelView
  if (!view || view.webContents.isDestroyed()) return null
  return view.webContents
}

/** 资料卡子视图；供窗口布局测试与状态检查使用。 */
export function getSidePanelView(): WebContentsView | null {
  return sidePanelView && !sidePanelView.webContents.isDestroyed() ? sidePanelView : null
}

function notifySidePanelState(): void {
  const state = getSidePanelState()
  const conversation = windows.get('conversation')
  if (conversation && !conversation.isDestroyed()) conversation.webContents.send(IPC.sidePanelStateChanged, state)
  getSidePanelWebContents()?.send(IPC.sidePanelStateChanged, state)
}

/**
 * 对话卡未展开资料卡时的窗口几何：由当前窗口几何与展开状态反推。
 * 拖动时系统只改窗口位置，这里仍能拿到对话卡真实的屏幕位置。
 */
function conversationBaseBounds(): Rectangle | null {
  const win = windows.get('conversation')
  if (!win || win.isDestroyed()) return null
  if (conversationFullscreen && fullscreenArea) {
    // 全屏时窗口固定铺满工作区，基准宽度表达为窗口去掉资料卡后的部分。
    return {
      x: fullscreenArea.x,
      y: fullscreenArea.y,
      width: fullscreenArea.width - conversationPanelWidth,
      height: fullscreenArea.height,
    }
  }
  const bounds = win.getBounds()
  if (!sidePanelExpanded || conversationPanelWidth <= 0) return bounds
  return {
    x: sidePanelSide === 'left' ? bounds.x + conversationPanelWidth : bounds.x,
    y: bounds.y,
    width: bounds.width - conversationPanelWidth,
    height: bounds.height,
  }
}

/** 展开资料卡后的窗口几何：只向资料卡一侧加宽，对话卡位置不动。 */
function expandedWindowBounds(base: Rectangle): Rectangle {
  return {
    x: sidePanelSide === 'left' ? base.x - conversationPanelWidth : base.x,
    y: base.y,
    width: base.width + conversationPanelWidth,
    height: base.height,
  }
}

/**
 * 按展开状态、附着侧与窗口几何排布资料卡子视图，并同步窗口大小。
 * 对话卡宽度固定并始终贴靠远离资料卡的一侧，窗口加宽只把多出的宽度交给资料卡：
 * 展开/收起不改变对话页布局，避免窗口 resize 与渲染层状态更新不同步导致的一帧闪烁。
 * 先排子视图、再改窗口几何：收起时先隐藏子视图再缩窗，展开时子视图就位后再加宽。
 * 改状态与改窗口几何之间固定先反推对话卡基准几何，再由调用方显式传入，避免前后状态混算。
 */
function applyConversationLayout(baseBounds?: Rectangle): void {
  const win = windows.get('conversation')
  if (!win || win.isDestroyed()) return
  const base = baseBounds ?? conversationBaseBounds()
  if (!base) return
  const view = sidePanelView
  if (view && !view.webContents.isDestroyed()) {
    // 全屏贴满工作区，子视图不再预留外侧阴影留白；平时保留 SUMMON_PADDING_X 容纳阴影。
    const outerPadding = conversationFullscreen ? 0 : SUMMON_PADDING_X
    const viewBounds: Rectangle = {
      x: sidePanelSide === 'left' ? 0 : base.width - outerPadding,
      y: 0,
      width: conversationPanelWidth + outerPadding,
      height: base.height,
    }
    if (!sameBounds(view.getBounds(), viewBounds)) view.setBounds(viewBounds)
    const shouldShow = sidePanelExpanded && sidePanelLoaded && conversationVisible && win.isVisible()
    if (view.getVisible() !== shouldShow) view.setVisible(shouldShow)
  }
  const target = conversationFullscreen && fullscreenArea
    ? fullscreenArea
    : sidePanelExpanded ? expandedWindowBounds(base) : base
  if (!sameBounds(win.getBounds(), target)) win.setBounds(target)
}

function disposeSidePanelView(): void {
  const view = sidePanelView
  if (!view) return
  sidePanelView = null
  sidePanelLoaded = false
  const conversation = windows.get('conversation')
  if (conversation && !conversation.isDestroyed()) {
    try { conversation.contentView.removeChildView(view) } catch { /* 窗口销毁过程中忽略 */ }
  }
  if (!view.webContents.isDestroyed()) view.webContents.close()
  void lockVault()
}

function ensureSidePanelView(): WebContentsView | null {
  const conversation = windows.get('conversation')
  if (!conversation || conversation.isDestroyed()) return null
  if (sidePanelView && !sidePanelView.webContents.isDestroyed()) return sidePanelView
  if (sidePanelView) disposeSidePanelView()
  const view = new WebContentsView({
    webPreferences: { ...baseWebPreferences(), backgroundThrottling: false },
  })
  sidePanelView = view
  sidePanelLoaded = false
  // 外形阴影由资料卡页面自身绘制，子视图其余区域必须保持透明。
  view.setBackgroundColor('#00000000')
  conversation.contentView.addChildView(view)
  view.setVisible(false)
  const contents = view.webContents
  contents.once('did-finish-load', () => {
    if (sidePanelView !== view) return
    sidePanelLoaded = true
    applyConversationLayout()
  })
  contents.on('render-process-gone', () => {
    if (appQuitting || sidePanelView !== view) return
    disposeSidePanelView()
    // 窗口仍可见且处于展开状态时立即重建，保持资料卡可用。
    if (sidePanelExpanded && conversationVisible) {
      ensureSidePanelView()
      applyConversationLayout()
    }
  })
  void loadRenderer(contents, 'sidePanel').catch((error) => {
    if (appQuitting || sidePanelView !== view) return
    console.error('资料卡加载失败', error)
    disposeSidePanelView()
  })
  return view
}

/** 展开或收起资料卡；收起时隐藏子视图、缩回窗口并开始密码本自动锁定倒计时。 */
export function setSidePanelExpanded(expanded: boolean): void {
  const next = Boolean(expanded)
  // 全屏时资料卡与对话卡并排常显，不允许单独收起。
  if (conversationFullscreen && !next) {
    notifySidePanelState()
    return
  }
  if (next === sidePanelExpanded) {
    notifySidePanelState()
    return
  }
  const conversation = windows.get('conversation')
  const base = conversationBaseBounds()
  const panelFocused = Boolean(getSidePanelWebContents()?.isFocused())
  sidePanelExpanded = next
  if (next) {
    ensureSidePanelView()
  } else {
    scheduleVaultAutoLock()
  }
  if (base) applyConversationLayout(base)
  if (!next && panelFocused && conversation && !conversation.isDestroyed() && conversationVisible) {
    conversation.webContents.focus()
  }
  notifySidePanelState()
}

/** 切换资料卡附着在对话卡的左侧或右侧；展开时窗口向新的一侧加宽，对话卡屏幕位置不变。 */
export function setSidePanelSide(side: SidePanelSide): void {
  if (side !== 'left' && side !== 'right') return
  if (side === sidePanelSide) {
    notifySidePanelState()
    return
  }
  // 先按切换前的状态反推对话卡基准几何，再按新侧重排窗口与子视图。
  const base = conversationBaseBounds()
  sidePanelSide = side
  if (base) applyConversationLayout(base)
  notifySidePanelState()
}

function navigateSidePanel(page: string): void {
  const view = ensureSidePanelView()
  if (!view) return
  const contents = view.webContents
  const send = (): void => {
    if (!contents.isDestroyed()) contents.send(IPC.sidePanelNavigate, page)
  }
  if (contents.isLoading()) contents.once('did-finish-load', send)
  else send()
}

/** 展开资料卡并唤出对话窗口；可选切到指定页面。 */
export function openSidePanel(page?: string): void {
  showConversation()
  setSidePanelExpanded(true)
  if (page) navigateSidePanel(page)
}

/** 快捷键切换资料卡展开与收起；对话窗口隐藏时先唤出并展开。 */
export function toggleSidePanel(): void {
  const win = windows.get('conversation')
  const visible = Boolean(win && !win.isDestroyed() && conversationVisible)
  if (!visible) {
    showConversation()
    setSidePanelExpanded(true)
    return
  }
  setSidePanelExpanded(!sidePanelExpanded)
}

export function closeSidePanel(): void {
  setSidePanelExpanded(false)
}

function enterConversationFullscreen(): void {
  const win = windows.get('conversation')
  if (!win || win.isDestroyed() || conversationFullscreen) return
  // 进入前记下对话卡基准几何，退出全屏时按它恢复普通窗口。
  const base = conversationBaseBounds()
  if (!base) return
  restoreBaseBounds = base
  fullscreenArea = screen.getDisplayMatching(win.getBounds()).workArea
  conversationFullscreen = true
  fullscreenDrag = null
  sidePanelExpanded = true
  ensureSidePanelView()
  // 先推送新状态让对话页拿到全屏卡片宽度，再改窗口几何。
  notifySidePanelState()
  applyConversationLayout()
}

function exitConversationFullscreen(): void {
  if (!conversationFullscreen) return
  const win = windows.get('conversation')
  const base = restoreBaseBounds
  conversationFullscreen = false
  fullscreenArea = null
  restoreBaseBounds = null
  // 退出全屏不自动收起资料卡，只把窗口恢复为普通展开布局。
  if (!win || win.isDestroyed()) return
  notifySidePanelState()
  applyConversationLayout(base ?? undefined)
}

/** 切换对话窗口全屏：铺满工作区并自动展开资料卡，退出时恢复原几何与展开状态。 */
export function toggleConversationFullscreen(): boolean {
  if (conversationFullscreen) exitConversationFullscreen()
  else enterConversationFullscreen()
  return conversationFullscreen
}

/** 启动时恢复上次附着的左右侧；资料卡子视图在对话窗口创建时预加载。 */
export function prepareSidePanel(side: SidePanelSide): void {
  sidePanelSide = side === 'left' ? 'left' : 'right'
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
  // 全屏是临时模式：隐藏前先退出全屏，恢复进入前的窗口几何与资料卡展开状态。
  if (conversationFullscreen) exitConversationFullscreen()
  // 资料卡与对话卡同属一个窗口，隐藏窗口即可一并隐藏；保留展开状态与页面，下次唤出一并恢复。
  if (sidePanelExpanded) scheduleVaultAutoLock()
  conversationVisible = false
  win?.hide()
  win?.webContents.send(IPC.conversationHidden)
  notifySidePanelState()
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
  conversationCardWidth = Math.max(0, width - 2 * SUMMON_PADDING_X)
  conversationPanelWidth = sidePanelWidthFor(area, conversationCardWidth)
  const topOffset = Math.min(SUMMON_EXPANDED_TOP_OFFSET, area.height - 1)
  const height = area.height - topOffset
  const card = new BrowserWindow({
    x: area.x + Math.round(Math.max(0, area.width - width) / 2), y: area.y + topOffset,
    width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    thickFrame: false, resizable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, icon: windowIcon,
    webPreferences: baseWebPreferences(),
  })
  windows.set('conversation', card)
  // 全屏时拖动标题区：取消系统对全屏窗口的移动，退出全屏并改为拖动恢复后的窗口。
  card.on('will-move', (event, newBounds) => {
    if (fullscreenDrag && (newBounds.width !== fullscreenDrag.originWidth || newBounds.height !== fullscreenDrag.originHeight)) {
      // 上一次全屏拖动已结束：普通尺寸的移动事件属于新的常规拖动，放行。
      fullscreenDrag = null
    }
    let drag = fullscreenDrag
    if (!drag) {
      if (!conversationFullscreen || !fullscreenArea) return
      const origin = { ...fullscreenArea }
      event.preventDefault()
      exitConversationFullscreen()
      drag = {
        originX: origin.x,
        originY: origin.y,
        originWidth: origin.width,
        originHeight: origin.height,
        start: card.getBounds(),
      }
      fullscreenDrag = drag
    } else {
      event.preventDefault()
    }
    const dx = Math.round(newBounds.x - drag.originX)
    const dy = Math.round(newBounds.y - drag.originY)
    const next = {
      ...drag.start,
      x: drag.start.x + dx,
      y: drag.start.y + dy,
    }
    if (!sameBounds(card.getBounds(), next)) card.setBounds(next)
  })
  card.on('close', event => {
    if (!appQuitting) { event.preventDefault(); hideConversation() }
  })
  card.on('closed', () => {
    cancelConversationReveal()
    disposeSidePanelView()
    windows.delete('conversation')
    conversationWanted = false
    conversationVisible = false
    conversationRendererReady = false
    conversationMessages.length = 0
    // 窗口销毁后下次重建从收起状态开始。
    sidePanelExpanded = false
    conversationFullscreen = false
    fullscreenArea = null
    restoreBaseBounds = null
    fullscreenDrag = null
    conversationCardWidth = 0
    conversationPanelWidth = 0
  })
  card.webContents.on('render-process-gone', () => { if (!card.isDestroyed()) card.destroy() })
  card.once('ready-to-show', () => {
    readyWindows.add(card)
    if (conversationWanted) showConversation()
  })
  ensureSidePanelView()
  applyConversationLayout()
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
  conversationVisible = true
  // 资料卡子视图随同一窗口一起显示，无需单独播放显示动画。
  applyConversationLayout()
  if (!win.isFocused()) win.focus()
  win.webContents.send(IPC.conversationFocusInput)
  notifySidePanelState()
}

export function toggleConversation(): void {
  const win = windows.get('conversation')
  // 未聚焦的普通窗口可能已被遮挡，快捷键应先唤回前台，再次按下才收起。
  if (conversationWanted && win && (!win.isVisible() || win.isFocused())) hideConversation(true)
  else showConversation()
}

export function placeWindow(window: BrowserWindow, bounds: WindowBounds): void {
  window.setBounds(boundsToRectangle(bounds))
}

export function broadcast(channel: string, payload: unknown): void {
  for (const window of windows.values()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
  getSidePanelWebContents()?.send(channel, payload)
}

export function allWindows(): BrowserWindow[] {
  return [...windows.values()].filter((window) => !window.isDestroyed())
}
