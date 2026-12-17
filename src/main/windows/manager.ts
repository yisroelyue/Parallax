import { app, BrowserWindow, powerMonitor, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { WindowBounds, WindowName } from '../../shared/types'
import type { DesktopNotification } from '../../shared/notification'
import { IPC } from '../../shared/channels'
import {
  SUMMON_BOTTOM_OFFSET,
  SUMMON_COLLAPSED_CARD_HEIGHT,
  SUMMON_COLLAPSED_HEIGHT,
  SUMMON_COMPACT_MAX_RATIO,
  SUMMON_EXPANDED_TOP_OFFSET,
  SUMMON_MIN_CARD_WIDTH,
  SUMMON_PADDING_X,
  SUMMON_PADDING_Y,
  SUMMON_WIDTH_RATIO,
  type SummonMetrics,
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
  summon: 'summon',
  sidePanel: 'sidePanel',
  notification: 'notification',
  notificationContent: 'notificationContent',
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

function primaryWorkArea(): Rectangle {
  return screen.getPrimaryDisplay().workArea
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

const SIDE_PANEL_EDGE_TRIGGER = 4
const SIDE_PANEL_HOVER_INTERVAL = 40
let sidePanelSide: 'left' | 'right' = 'left'
let sidePanelHoverTimer: ReturnType<typeof setInterval> | null = null
let sidePanelHoverArea: Rectangle | null = null
let sidePanelAtEdge = false
let sidePanelEntered = false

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
  const summon = windows.get('summon')
  return summon && !summon.isDestroyed()
    ? screen.getDisplayMatching(summon.getBounds()).workArea
    : cursorWorkArea()
}

/** 预创建资料窗口，隐藏时保留已加载页面，避免靠边唤出时重新加载。 */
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
  window.setAlwaysOnTop(true, 'pop-up-menu')
  windows.set('sidePanel', window)
  // 休眠恢复后合成画面可能失效，重绘时保留当前页面和草稿。
  const repaint = (): void => {
    if (!window.isDestroyed() && window.isVisible()) window.webContents.invalidate()
  }
  powerMonitor.on('resume', repaint)
  window.webContents.on('render-process-gone', (_event, details) => {
    if (appQuitting || window.isDestroyed()) return
    console.error('资料窗口渲染进程已退出', details.reason, details.exitCode)
    // 走正常关闭清理，下次触边重新创建，避免反复崩溃时循环重启。
    window.destroy()
  })
  void loadRenderer(window, 'sidePanel').catch((error) => {
    if (appQuitting || window.isDestroyed()) return
    console.error('资料窗口加载失败', error)
    window.destroy()
  })
  // 从侧窗切到其他应用时，消息卡仍应按原规则失焦收起。
  window.on('blur', () => scheduleSummonBlurHide())
  window.on('closed', () => {
    powerMonitor.removeListener('resume', repaint)
    windows.delete('sidePanel')
    sidePanelHoverArea = null
    sidePanelEntered = false
    void lockVault()
    scheduleSummonBlurHide()
  })
  return window
}

/** 独立资料窗口：复用页面，不参与唤出卡的消息视图与失焦规则。 */
export async function openSidePanel(page?: string, area = sidePanelArea(), focus = true): Promise<void> {
  const window = createSidePanelWindow(area)
  const bounds = sidePanelBounds(area, sidePanelSide)
  if (!sameBounds(window.getBounds(), bounds)) window.setBounds(bounds)
  const target = window
  const reveal = (): void => {
    if (target.isDestroyed()) return
    if (focus && page) target.webContents.send(IPC.sidePanelNavigate, page)
    target.webContents.send(IPC.sidePanelVisibilityChanged, true)
    if (focus) {
      target.show()
      target.focus()
    } else {
      target.showInactive()
    }
    target.webContents.invalidate()
  }
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', reveal)
  else reveal()
}

export function closeSidePanel(): void {
  const window = windows.get('sidePanel')
  if (!window || window.isDestroyed() || !window.isVisible()) return
  // 保留当前页面与未保存草稿，密码本到期锁定时再通知渲染层清除。
  window.webContents.send(IPC.sidePanelVisibilityChanged, false)
  window.hide()
  sidePanelHoverArea = null
  sidePanelEntered = false
  scheduleVaultAutoLock()
  scheduleSummonBlurHide()
}

export function positionSidePanel(side: 'left' | 'right'): void {
  if (sidePanelSide !== side) sidePanelAtEdge = false
  sidePanelSide = side
  const window = windows.get('sidePanel')
  if (window && !window.isDestroyed()) window.setBounds(sidePanelBounds(sidePanelHoverArea ?? sidePanelArea(), side))
}

/** 鼠标抵达所选侧的屏幕边缘时显示资料窗口，离开窗口与边缘之间的区域时关闭。 */
export function startSidePanelHover(side: 'left' | 'right'): void {
  sidePanelSide = side
  createSidePanelWindow(cursorWorkArea())
  if (sidePanelHoverTimer) return
  sidePanelHoverTimer = setInterval(() => {
    const point = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(point).workArea
    // 只接受所选侧工作区内的边缘带，另一侧或工作区外都不触发。
    const insideArea = point.x >= area.x && point.x < area.x + area.width &&
      point.y >= area.y && point.y < area.y + area.height
    // 触发带取工作区底部 3/4，顶部 1/4 边缘不唤起资料窗口。
    const inLowerThreeQuarters = point.y >= area.y + area.height / 4
    const atEdge = insideArea && inLowerThreeQuarters && (sidePanelSide === 'left'
      ? point.x < area.x + SIDE_PANEL_EDGE_TRIGGER
      : point.x >= area.x + area.width - SIDE_PANEL_EDGE_TRIGGER)
    const window = windows.get('sidePanel')
    if (atEdge && !sidePanelAtEdge && (!window || window.isDestroyed() || !window.isVisible())) {
      sidePanelHoverArea = area
      sidePanelEntered = false
      void openSidePanel('todos', area, false)
    }
    sidePanelAtEdge = atEdge
    if (!window || window.isDestroyed() || !window.isVisible() || !sidePanelHoverArea) return
    const bounds = window.getBounds()
    const left = sidePanelSide === 'left' ? sidePanelHoverArea.x : bounds.x
    const right = sidePanelSide === 'left'
      ? bounds.x + bounds.width
      : sidePanelHoverArea.x + sidePanelHoverArea.width
    const insideWindow = point.x >= bounds.x && point.x < bounds.x + bounds.width &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height
    if (insideWindow) {
      sidePanelEntered = true
      return
    }
    const inApproach = point.x >= left && point.x < right &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height
    if (!sidePanelEntered && inApproach) return
    closeSidePanel()
  }, SIDE_PANEL_HOVER_INTERVAL)
}

export function stopSidePanelHover(): void {
  if (sidePanelHoverTimer) clearInterval(sidePanelHoverTimer)
  sidePanelHoverTimer = null
}

// —— 唤出卡（summon）：透明无边框、置顶、不占任务栏，底部居中 ——

/** 消息卡窗口高度：渲染层测量后上报，隐藏期间也保留。 */
let summonCollapsedHeight = SUMMON_COLLAPSED_HEIGHT
/** 当前是否为对话卡；隐藏与唤起保留该状态，只由右上角关闭按钮收起。 */
let summonExpanded = false
/** 固定状态只驻留主进程内存，隐藏与重新唤起时保留。 */
let summonPinned = false
/** 卡片出现时锁定的显示器工作区；展开/收起不会跟着鼠标跨屏。 */
let summonArea: Rectangle | null = null
/** 首次唤起后沿用窗口当前位置，隐藏不重置拖动位置。 */
let summonPositioned = false
let summonBlurTimer: ReturnType<typeof setTimeout> | null = null
/** 透明窗口首帧遮罩：show 后等一两帧再显现，避免重排/合成闪烁。 */
let summonRevealTimer: ReturnType<typeof setTimeout> | null = null
/** 唤起卡片前的前台窗口句柄；热键收起时把焦点还给原应用。 */
let summonPreviousForeground: string | null = null
let summonRestoreTimer: ReturnType<typeof setTimeout> | null = null

/** 两种卡片共用失焦检查，焦点留在资料侧窗时豁免。 */
function scheduleSummonBlurHide(): void {
  if (summonBlurTimer) clearTimeout(summonBlurTimer)
  summonBlurTimer = setTimeout(() => {
    summonBlurTimer = null
    if (summonPinned) return
    const window = windows.get('summon')
    if (!window || window.isDestroyed() || !window.isVisible() || window.isFocused()) return
    if (window.webContents.isDevToolsOpened()) return
    if (windows.get('sidePanel')?.isFocused()) return
    hideSummon()
  }, 120)
}

function cursorWorkArea(): Rectangle {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
}

export function getSummonPinned(): boolean {
  return summonPinned
}

/** 固定时取消已排队的失焦隐藏；取消固定后重新检查当前焦点。 */
export function setSummonPinned(pinned: boolean): boolean {
  summonPinned = pinned
  if (summonBlurTimer) {
    clearTimeout(summonBlurTimer)
    summonBlurTimer = null
  }
  if (!pinned) scheduleSummonBlurHide()
  return summonPinned
}

/** 唤起前记住当前前台窗口；卡片已经聚焦时前台就是自己，不覆盖原记录。 */
function rememberSummonForeground(window: BrowserWindow): void {
  if (process.platform !== 'win32') return
  if (window.isVisible() && window.isFocused()) return
  try {
    const handle = foregroundHandle()
    if (handle && handle !== '0' && handle !== 'null') summonPreviousForeground = handle
  } catch {
    // 原生窗口接口不可用时不影响卡片唤出
  }
}

/** 收起后把焦点还给唤起前的应用；只在热键/显式收起时调用，失焦收起不抢焦点。 */
function restoreSummonForeground(): void {
  const handle = summonPreviousForeground
  summonPreviousForeground = null
  if (process.platform !== 'win32' || !handle) return
  if (summonRestoreTimer) clearTimeout(summonRestoreTimer)
  // 等窗口真正隐藏后再还焦点，避免系统又把焦点交回卡片
  summonRestoreTimer = setTimeout(() => {
    summonRestoreTimer = null
    // 收起后又被立刻唤起：不要抢走卡片刚拿到的焦点
    const window = windows.get('summon')
    if (window && !window.isDestroyed() && window.isVisible()) return
    try {
      focusHandle(handle)
    } catch {
      // 目标窗口已关闭或被系统拒绝，保持当前焦点
    }
  }, 0)
}

/** 消息卡高度上限（不含上下留白）。 */
function compactMaxCardHeight(area: Rectangle): number {
  return Math.max(
    SUMMON_COLLAPSED_CARD_HEIGHT,
    Math.round(area.height * SUMMON_COMPACT_MAX_RATIO),
  )
}

/** 对话卡窗口高度：上下各留出与工作区边缘的距离。 */
function expandedWindowHeight(area: Rectangle): number {
  return Math.max(
    SUMMON_COLLAPSED_HEIGHT,
    area.height - SUMMON_EXPANDED_TOP_OFFSET - SUMMON_BOTTOM_OFFSET,
  )
}

/** 消息卡窗口高度：上下留白加到卡片上限上，并确保不顶出工作区。 */
function clampCompactWindowHeight(height: number, area: Rectangle): number {
  const max = Math.max(
    SUMMON_COLLAPSED_HEIGHT,
    Math.min(
      compactMaxCardHeight(area) + SUMMON_PADDING_Y * 2,
      area.height - SUMMON_BOTTOM_OFFSET - SUMMON_EXPANDED_TOP_OFFSET,
    ),
  )
  return Math.max(SUMMON_COLLAPSED_HEIGHT, Math.min(Math.round(height), max))
}

function summonBounds(area: Rectangle = summonArea ?? primaryWorkArea()): WindowBounds {
  const height = summonExpanded
    ? expandedWindowHeight(area)
    : clampCompactWindowHeight(summonCollapsedHeight, area)
  // 卡片占屏幕宽度的 40%，窗口另外留出左右阴影区
  const cardWidth = Math.max(
    Math.min(area.width, SUMMON_MIN_CARD_WIDTH),
    Math.round(area.width * SUMMON_WIDTH_RATIO),
  )
  const width = Math.min(area.width, cardWidth + SUMMON_PADDING_X * 2)
  const y = summonExpanded
    ? area.y + SUMMON_EXPANDED_TOP_OFFSET
    : area.y + area.height - height - SUMMON_BOTTOM_OFFSET
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y,
    width,
    height,
  }
}

function metricsForArea(area: Rectangle): SummonMetrics {
  return { compactMaxCardHeight: compactMaxCardHeight(area) }
}

/** 几何是否已经一致（1px 内视为一致，避免 DPI 取整造成反复 setBounds）。 */
function sameBounds(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1
}

/** 只在几何真正变化时改窗口，避免唤起后被渲染层的高度上报重复 resize 一次。 */
function applySummonBounds(window: BrowserWindow, area: Rectangle, resetPosition = false): void {
  if (window.isDestroyed()) return
  const target = boundsToRectangle(summonBounds(area))
  const current = window.getBounds()
  if (!resetPosition) {
    // 内容增高或切换卡片时锚定输入卡底边，保留用户拖动后的位置。
    const bottom = current.y + current.height
    if (summonExpanded) {
      target.height = Math.min(target.height, Math.max(
        SUMMON_COLLAPSED_HEIGHT,
        bottom - area.y - SUMMON_EXPANDED_TOP_OFFSET,
      ))
    }
    target.x = current.x
    target.y = bottom - target.height
  }
  if (sameBounds(current, target)) return
  window.setBounds(target)
}

/** 显示前的最后一步：定位、聚焦并通知渲染层同步尺寸，保留当前消息卡/对话卡状态。 */
function revealSummon(window: BrowserWindow, area: Rectangle): void {
  if (window.isDestroyed()) return
  if (summonBlurTimer) {
    clearTimeout(summonBlurTimer)
    summonBlurTimer = null
  }
  summonArea = area
  summonCollapsedHeight = clampCompactWindowHeight(summonCollapsedHeight, area)
  const wasVisible = window.isVisible()
  // 透明窗口在 Windows 上 show 的第一帧可能先露出空白/旧尺寸；
  // 先以 0 透明度显示，等一帧合成完成后再显现。
  if (!wasVisible) {
    if (summonRevealTimer) clearTimeout(summonRevealTimer)
    window.setOpacity(0)
  }
  applySummonBounds(window, area, !summonPositioned)
  summonPositioned = true
  window.show()
  // show() 本身已经会聚焦；只有系统没给焦点时才补一次，避免重复激活造成闪烁。
  if (!window.isFocused()) window.focus()
  if (!wasVisible) {
    summonRevealTimer = setTimeout(() => {
      summonRevealTimer = null
      if (window.isDestroyed()) return
      window.setOpacity(1)
    }, 32)
  }
  window.webContents.send(IPC.summonReset, false)
  window.webContents.send(IPC.summonMetrics, metricsForArea(area))
  window.webContents.send(IPC.summonFocusInput)
}

/** 预创建或复用唤出卡窗口（不显示）。 */
export function createSummonWindow(): BrowserWindow {
  const existing = windows.get('summon')
  if (existing && !existing.isDestroyed()) return existing

  summonPositioned = false
  const window = new BrowserWindow({
    ...boundsToRectangle(summonBounds(primaryWorkArea())),
    show: false,
    title: 'Parallax',
    frame: false,
    // 透明窗口承载 CSS 圆角与阴影；背景色必须完全透明，否则会露出矩形底
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    icon: windowIcon,
    webPreferences: { ...baseWebPreferences(), backgroundThrottling: false },
  })
  window.setAlwaysOnTop(true, 'pop-up-menu')
  windows.set('summon', window)
  loadRenderer(window, 'summon')

  window.on('close', (event) => {
    if (appQuitting) return
    event.preventDefault()
    // Alt+F4 / 关闭事件同样把焦点还给唤起前的应用
    hideSummon(true)
  })
  window.once('ready-to-show', () => {
    readyWindows.add(window)
    if (pendingShow.has(window)) {
      pendingShow.delete(window)
      revealSummon(window, summonArea ?? cursorWorkArea())
    }
  })
  // 失焦收起：走短延迟，给输入法候选框、右键菜单等系统浮层留出反应时间。
  // 失焦一律收起；运行中的回合留在主进程后台继续执行。
  window.on('blur', () => {
    // 用户切到了别的应用：立刻记住它，热键收起时把焦点还给它而不是更早的应用。
    setTimeout(() => rememberSummonForeground(window), 50)
    scheduleSummonBlurHide()
  })
  window.on('closed', () => {
    windows.delete('summon')
  })
  return window
}

/** 首次在鼠标所在显示器唤起，之后保留窗口位置与消息卡/对话卡状态。 */
export function showSummon(): void {
  if (summonRestoreTimer) {
    clearTimeout(summonRestoreTimer)
    summonRestoreTimer = null
  }
  const window = createSummonWindow()
  summonArea = summonPositioned
    ? screen.getDisplayMatching(window.getBounds()).workArea
    : cursorWorkArea()
  rememberSummonForeground(window)
  if (!readyWindows.has(window)) {
    pendingShow.add(window)
    return
  }
  revealSummon(window, summonArea)
}

/**
 * 隐藏卡片。`restoreFocus` 只在热键/显式收起时为 true：
 * 失焦自动收起说明用户已经主动切走，不能把焦点抢回来。
 */
export function hideSummon(restoreFocus = false): void {
  if (summonBlurTimer) {
    clearTimeout(summonBlurTimer)
    summonBlurTimer = null
  }
  if (summonRevealTimer) {
    clearTimeout(summonRevealTimer)
    summonRevealTimer = null
  }
  const window = windows.get('summon')
  if (window && !window.isDestroyed()) {
    // 隐藏时通知渲染层清掉消息卡当前展示，保留对话卡展开状态。
    window.webContents.send(IPC.summonReset, true)
    window.hide()
  }
  if (restoreFocus) restoreSummonForeground()
}

/** 热键切换：可见就收起并把焦点还给当前原应用，隐藏才唤起。 */
export function toggleSummon(): void {
  const window = createSummonWindow()
  if (window.isVisible()) {
    // 卡片失焦但还可见（如对话卡）时，当前前台就是用户新切过去应用，先记下它。
    rememberSummonForeground(window)
    hideSummon(true)
    return
  }
  showSummon()
}

/** 渲染层按内容测量出的消息卡高度；对话卡下忽略，隐藏时只记录。 */
export function resizeSummon(height: number): void {
  if (!Number.isFinite(height)) return
  if (summonExpanded) return
  const window = windows.get('summon')
  if (!window || window.isDestroyed()) return
  const area = summonArea ?? cursorWorkArea()
  summonCollapsedHeight = clampCompactWindowHeight(height, area)
  if (!window.isVisible()) return
  applySummonBounds(window, area)
}

/** 切换消息卡 / 对话卡：主进程负责窗口高度，渲染层只负责内容。 */
export function setSummonExpanded(expanded: boolean): void {
  summonExpanded = expanded
  const window = windows.get('summon')
  if (!window || window.isDestroyed()) return
  const area = summonArea ?? cursorWorkArea()
  if (!window.isVisible()) return
  applySummonBounds(window, area)
}

/** 当前显示器下的消息卡尺寸上限。 */
export function getSummonMetrics(): SummonMetrics {
  return metricsForArea(summonArea ?? cursorWorkArea())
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
