import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { WindowBounds, WindowName } from '../../shared/types'
import { IPC } from '../../shared/channels'
import { APP_REGISTRY } from '../apps/registry'
import { ipcNamespaceArguments } from '../apps/types'

/** 与 Flutter 版 `WindowCoordinator._menuMargin` 保持一致：窗口内为阴影留的呼吸区。 */
export const MENU_MARGIN = 8

const MENU_WIDTH_RATIO = 0.6
const MENU_HEIGHT_RATIO = 0.7
/** 窗口最小尺寸。 */
const MENU_MIN_WIDTH = 360
const MENU_MIN_HEIGHT = 200

const windows = new Map<WindowName, BrowserWindow>()
const readyWindows = new WeakSet<BrowserWindow>()
const pendingShow = new WeakSet<BrowserWindow>()
let appQuitting = false
/** menu 窗口几何记忆：用户拖动/调整后的位置与尺寸，null 时用默认比例居中 */
let menuRect: WindowBounds | null = null

/** before-quit 时调用，允许常驻窗口真正关闭。 */
export function markAppQuitting(): void {
  appQuitting = true
}

const PAGE_BY_NAME: Record<WindowName, string> = {
  menu: 'menu',
}

const isDevelopment = Boolean(process.env.ELECTRON_RENDERER_URL)
const windowIcon = join(
  app.isPackaged ? process.resourcesPath : app.getAppPath(),
  'assets',
  'logo.ico',
)

function loadRenderer(window: BrowserWindow, name: WindowName): void {
  const page = PAGE_BY_NAME[name]
  if (isDevelopment) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}.html`)
  } else {
    void window.loadFile(join(__dirname, `../renderer/${page}.html`))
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

/**
 * 隐藏/最小化前是否处于最大化。
 *
 * Windows 在 hide()/minimize() 之后重新显示时会把最大化窗口当成普通窗口
 * 显示出来（`show()` 走的是「按当前尺寸显示」的语义），最大化的原生状态与
 * bounds 都会退回普通几何。这里在收起前记一份，唤回时补回最大化。
 * 每次收起都会重算，所以不会出现「已经手动还原了还被强行最大化」。
 */
const maximizedBeforeHide = new WeakSet<BrowserWindow>()

function rememberMaximizedBeforeHide(window: BrowserWindow): void {
  if (isWindowMaximized(window)) maximizedBeforeHide.add(window)
  else maximizedBeforeHide.delete(window)
}

/** 唤回时正在复原最大化的窗口：这段窗口消息里的中间几何不是用户选的尺寸，不写进 menuRect。 */
const suppressBoundsMemory = new WeakSet<BrowserWindow>()

/**
 * 显示后补回最大化。
 *
 * 隐藏/最小化后 `show()` 走的是「按当前几何显示」的语义，最大化的原生状态与
 * bounds 都已退回普通几何，所以唤回时按收起前记下的状态重建：
 * 先走原生 maximize()，副屏跨 DPI 下原生状态不落地时（见 isWindowMaximized），
 * 直接把 bounds 铺到所在显示器工作区——bounds 判据同样认作最大化。
 */
function restoreMaximizedOnShow(window: BrowserWindow): void {
  if (window.isDestroyed() || !maximizedBeforeHide.has(window)) return
  if (!isWindowMaximized(window)) {
    window.maximize()
    if (!isWindowMaximized(window)) {
      window.setBounds(screen.getDisplayMatching(window.getBounds()).workArea)
    }
  }
  // 复原是同步的，但渲染层要靠这条通知才知道顶栏该显示「还原」按钮
  notifyMaximizedState(window, isWindowMaximized(window))
}

/** 切换最大化/还原，返回切换后的真实状态。 */
export function toggleWindowMaximized(window: BrowserWindow): boolean {
  if (isWindowMaximized(window)) {
    const restore = restoreRects.get(window) ?? (menuRect ? boundsToRectangle(menuRect) : undefined)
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

export function menuBounds(anchor?: Rectangle): WindowBounds {
  // 几何以窗口所在显示器为准，否则副屏窗口会被主屏工作区钳回主屏
  const area = anchor ? screen.getDisplayMatching(anchor).workArea : primaryWorkArea()
  // 记忆的尺寸优先（用户拖边调整过就不再重置），仅上限钳制到当前工作区
  const width = Math.min(
    menuRect?.width ?? Math.round(area.width * MENU_WIDTH_RATIO),
    area.width,
  )
  const height = Math.min(
    menuRect?.height ?? Math.round(area.height * MENU_HEIGHT_RATIO),
    area.height,
  )
  const x = menuRect?.x ?? area.x + Math.round((area.width - width) / 2)
  const y = menuRect?.y ?? area.y + Math.round((area.height - height) / 2)
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width,
    height,
  }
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

export function createMenuWindow(showOnReady = false): BrowserWindow {
  const existing = windows.get('menu')
  if (existing && !existing.isDestroyed()) return existing

  const bounds = menuBounds()
  const window = new BrowserWindow({
    ...boundsToRectangle(bounds),
    show: false,
    title: 'Parallax',
    frame: false,
    // 无边框自定义标题栏，拖边缩放仍交给 Windows 原生处理。
    thickFrame: true,
    movable: true,
    // 透明窗口不支持可靠的原生缩放；使用普通无边框窗口承载顶栏拖动和边缘缩放。
    transparent: false,
    backgroundMaterial: 'none',
    hasShadow: false,
    icon: windowIcon,
    resizable: true,
    skipTaskbar: false,
    minWidth: MENU_MIN_WIDTH,
    minHeight: MENU_MIN_HEIGHT,
    alwaysOnTop: false,
    // 隐藏期间保持渲染，避免再次显示时先出现一帧旧画面/空白
    webPreferences: { ...baseWebPreferences(), backgroundThrottling: false },
  })
  windows.set('menu', window)
  loadRenderer(window, 'menu')
  window.on('close', (event) => {
    if (appQuitting) return
    event.preventDefault()
    hideAndReleaseFocus(window)
  })
  window.once('ready-to-show', () => {
    readyWindows.add(window)
    if (showOnReady || pendingShow.has(window)) showMenu()
  })
  // move/resize 统一记忆完整几何：拖动、拖边调整、place 接口都经这两个事件落到 menuRect
  const rememberMenuBounds = (): void => {
    if (window.isDestroyed() || suppressBoundsMemory.has(window) || isWindowMaximized(window)) return
    const { x, y, width, height } = window.getBounds()
    menuRect = { x, y, width, height }
  }
  window.on('move', rememberMenuBounds)
  window.on('resize', rememberMenuBounds)
  // 最大化状态以 bounds 为准（同 isWindowMaximized 的原因），系统方式触发的
  // 最大化/还原（Win+↑、双击标题栏）也在这里同步给渲染层
  window.on('maximize', () => notifyMaximizedState(window, isWindowMaximized(window)))
  window.on('unmaximize', () => notifyMaximizedState(window, isWindowMaximized(window)))
  window.on('closed', () => {
    windows.delete('menu')
  })
  return window
}

export function showMenu(): void {
  const window = createMenuWindow()
  if (!readyWindows.has(window)) {
    pendingShow.add(window)
    return
  }

  // 只有从「隐藏/最小化」唤回才需要修正状态；已经可见的窗口按用户当前状态显示，
  // 不能在可见时把用户刚还原的窗口又顶成最大化。
  const restoring = window.isMinimized() || !window.isVisible()
  // 几何只在创建窗口时设置一次：重新显示（快捷键/托盘/二次 focus）不再 setBounds，
  // 避免覆盖用户手动拖动、缩放后的尺寸。move/resize 事件已把最新几何记入 menuRect。
  window.show()
  if (restoring) {
    suppressBoundsMemory.add(window)
    restoreMaximizedOnShow(window)
    // show()/maximize() 的几何回落事件是异步派发的：等它们走完再恢复记忆，
    // 期间用户拖动会持续产生 move 事件，只可能丢这一次中间态。
    setTimeout(() => suppressBoundsMemory.delete(window), 200)
  }
  window.focus()
}

function hideAndReleaseFocus(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  // 收起前记下最大化状态：hide() 之后窗口会丢掉这一状态，唤回时靠它复原
  rememberMaximizedBeforeHide(window)
  if (window.isFocused()) window.blur()
  window.hide()
}

export function hideMenu(): void {
  const window = windows.get('menu')
  if (window) hideAndReleaseFocus(window)
}

export function toggleMenu(): void {
  const window = createMenuWindow()
  if (window.isMinimized() || !window.isVisible() || !window.isFocused()) {
    showMenu()
    return
  }
  // 最小化同样会退掉最大化：收起前记一份，唤回时复原
  rememberMaximizedBeforeHide(window)
  window.minimize()
}

export function placeWindow(window: BrowserWindow, bounds: WindowBounds): void {
  // menu 的几何记忆统一由 move/resize 事件回调落账，这里只负责应用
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
