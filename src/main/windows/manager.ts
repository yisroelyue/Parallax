import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { WindowBounds, WindowName } from '../../shared/types'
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

const windows = new Map<WindowName, BrowserWindow>()
const readyWindows = new WeakSet<BrowserWindow>()
const pendingShow = new WeakSet<BrowserWindow>()
let appQuitting = false

/** before-quit 时调用，允许常驻窗口真正关闭。 */
export function markAppQuitting(): void {
  appQuitting = true
}

const PAGE_BY_NAME: Record<WindowName, string> = {
  summon: 'summon',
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

// —— 唤出卡（summon）：透明无边框、置顶、不占任务栏，底部居中 ——

/** 紧凑态窗口高度：渲染层测量后上报，隐藏期间也保留。 */
let summonCollapsedHeight = SUMMON_COLLAPSED_HEIGHT
/** 当前是否处于扩展态；每次唤起都会回到紧凑态。 */
let summonExpanded = false
/** 卡片出现时锁定的显示器工作区；展开/收起不会跟着鼠标跨屏。 */
let summonArea: Rectangle | null = null
/** 流式回答期间失焦不自动收起。 */
const summonKeepOnBlur = new WeakSet<BrowserWindow>()
let summonBlurTimer: ReturnType<typeof setTimeout> | null = null

function cursorWorkArea(): Rectangle {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
}

/** 紧凑态卡片高度上限（不含上下留白）。 */
function compactMaxCardHeight(area: Rectangle): number {
  return Math.max(
    SUMMON_COLLAPSED_CARD_HEIGHT,
    Math.round(area.height * SUMMON_COMPACT_MAX_RATIO),
  )
}

/** 扩展态窗口高度：上下各留出与工作区边缘的距离。 */
function expandedWindowHeight(area: Rectangle): number {
  return Math.max(
    SUMMON_COLLAPSED_HEIGHT,
    area.height - SUMMON_EXPANDED_TOP_OFFSET - SUMMON_BOTTOM_OFFSET,
  )
}

/** 紧凑态窗口高度：上下留白加到卡片上限上，并确保不顶出工作区。 */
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

/** 显示前的最后一步：回到紧凑态、定位、聚焦并通知渲染层同步尺寸。 */
function revealSummon(window: BrowserWindow, area: Rectangle): void {
  if (window.isDestroyed()) return
  summonExpanded = false
  summonArea = area
  summonCollapsedHeight = clampCompactWindowHeight(summonCollapsedHeight, area)
  window.setBounds(boundsToRectangle(summonBounds(area)))
  window.show()
  window.focus()
  window.webContents.send(IPC.summonReset)
  window.webContents.send(IPC.summonMetrics, metricsForArea(area))
  window.webContents.send(IPC.summonFocusInput)
}

/** 预创建或复用唤出卡窗口（不显示）。 */
export function createSummonWindow(): BrowserWindow {
  const existing = windows.get('summon')
  if (existing && !existing.isDestroyed()) return existing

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
    hideSummon()
  })
  window.once('ready-to-show', () => {
    readyWindows.add(window)
    if (pendingShow.has(window)) {
      pendingShow.delete(window)
      revealSummon(window, summonArea ?? cursorWorkArea())
    }
  })
  // 失焦收起：走短延迟，给输入法候选框、右键菜单等系统浮层留出反应时间。
  // 扩展态占满屏幕且用于阅读，失焦不收起；流式回答期间由渲染层标记豁免。
  window.on('blur', () => {
    if (summonBlurTimer) clearTimeout(summonBlurTimer)
    summonBlurTimer = setTimeout(() => {
      summonBlurTimer = null
      if (window.isDestroyed() || !window.isVisible() || window.isFocused()) return
      if (summonExpanded || summonKeepOnBlur.has(window) || window.webContents.isDevToolsOpened()) return
      window.hide()
    }, 120)
  })
  window.on('closed', () => {
    windows.delete('summon')
  })
  return window
}

/** 唤起卡片：定位到当前鼠标所在显示器，固定回到紧凑态。 */
export function showSummon(): void {
  summonArea = cursorWorkArea()
  summonExpanded = false
  const window = createSummonWindow()
  if (!readyWindows.has(window)) {
    pendingShow.add(window)
    return
  }
  revealSummon(window, summonArea)
}

export function hideSummon(): void {
  if (summonBlurTimer) {
    clearTimeout(summonBlurTimer)
    summonBlurTimer = null
  }
  const window = windows.get('summon')
  if (window && !window.isDestroyed()) window.hide()
}

/** 热键切换：可见且聚焦时收起，否则唤出并聚焦。 */
export function toggleSummon(): void {
  const window = createSummonWindow()
  if (window.isVisible() && window.isFocused()) {
    hideSummon()
    return
  }
  showSummon()
}

/** 渲染层按内容测量出的紧凑态高度；扩展态下忽略，隐藏时只记录。 */
export function resizeSummon(height: number): void {
  if (!Number.isFinite(height)) return
  if (summonExpanded) return
  const window = windows.get('summon')
  if (!window || window.isDestroyed()) return
  const area = summonArea ?? cursorWorkArea()
  summonCollapsedHeight = clampCompactWindowHeight(height, area)
  if (!window.isVisible()) return
  window.setBounds(boundsToRectangle(summonBounds(area)))
}

/** 切换紧凑态 / 扩展态：主进程负责窗口高度，渲染层只负责内容。 */
export function setSummonExpanded(expanded: boolean): void {
  summonExpanded = expanded
  const window = windows.get('summon')
  if (!window || window.isDestroyed()) return
  const area = summonArea ?? cursorWorkArea()
  if (!window.isVisible()) return
  window.setBounds(boundsToRectangle(summonBounds(area)))
}

/** 流式回答期间保持卡片可见，避免用户点别处时丢掉正在生成的回答。 */
export function setSummonKeepOnBlur(keep: boolean): void {
  const window = windows.get('summon')
  if (!window || window.isDestroyed()) return
  if (!keep) {
    summonKeepOnBlur.delete(window)
    return
  }
  if (summonBlurTimer) {
    clearTimeout(summonBlurTimer)
    summonBlurTimer = null
  }
  summonKeepOnBlur.add(window)
}

/** 当前显示器下的紧凑态尺寸上限。 */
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
