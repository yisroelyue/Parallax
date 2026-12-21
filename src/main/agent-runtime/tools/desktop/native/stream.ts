import { BrowserWindow, desktopCapturer, ipcMain, type WebContents } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../../../../shared/channels.js'
import { ipcNamespaceArguments } from '../../../../apps/types.js'
import type { CaptureChangedEvent, CaptureCommandBody, CaptureGrabResult, CaptureReply, CaptureStartResult } from '../../../../../shared/capture.js'
import type { ImageToolOutput } from '../../types.js'
import { displayBounds, displaySignature, finishCapture, intersectRegions, type CaptureMeta, type CaptureRegion } from './screen.js'
import { foregroundHandle } from './windows.js'

/**
 * 桌面视频流采集：一个隐藏采集窗口承载目标显示器的 MediaStream。
 *
 * - 帧差在采集页本地按帧计算（arm → changed 事件），不用每 150ms 重新调 desktopCapturer；
 * - 截图直接取当前视频帧裁剪编码（grab），不用重开全分辨率采集；
 * - 隐藏窗口 show:false、不可聚焦、不进任务栏，不会出现在桌面窗口列表或截屏画面里；
 * - 采集页是独立 HTML 入口（capture.html + entries/capture.ts），遵守每窗口一套入口的约定；
 * - 任何一步失败都返回 undefined / false，由调用方回退到 desktopCapturer 的静态截图路径；
 * - 采集只在桌面任务真正使用工具期间存在：启动后空闲 60 秒自动停止，任务清理时显式停止。
 */
const STREAM_IDLE_MS = 60_000
const STREAM_FAIL_COOLDOWN_MS = 30_000
const STREAM_READY_TIMEOUT_MS = 3000
const STREAM_START_TIMEOUT_MS = 3000
const STREAM_ARM_TIMEOUT_MS = 1000
const STREAM_GRAB_TIMEOUT_MS = 2000
/** 主进程等变化事件的宽限：采集页自己会按 timeoutMs 报无变化，这里只兜底丢失回执。 */
const CHANGE_EVENT_MARGIN_MS = 600

export interface StreamPoint { x: number; y: number }

interface ActiveStream {
  displayId: number
  signature: string
  window: BrowserWindow
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface ChangeWaiter {
  resolve: (event: CaptureChangedEvent) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

let active: ActiveStream | undefined
let starting: Promise<ActiveStream | undefined> | undefined
let failedUntil = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
let requestSeq = 1
let ipcRegistered = false
let captureContents: WebContents | undefined
let readyWaiter: { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined
const pending = new Map<number, PendingCall>()
const changeWaiters = new Map<number, ChangeWaiter>()

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/** 采集页通道只在主进程首次启动采集时注册，纯 Node 测试环境不会走到这里。 */
function registerIpc(): void {
  if (ipcRegistered) return
  ipcRegistered = true
  ipcMain.handle(IPC.captureReady, (event) => {
    if (event.sender !== captureContents) return false
    if (readyWaiter) {
      const waiter = readyWaiter
      readyWaiter = undefined
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    return true
  })
  ipcMain.handle(IPC.captureReply, (event, raw: unknown) => {
    if (event.sender !== captureContents) return false
    const reply = raw as CaptureReply
    const item = pending.get(reply.id)
    if (!item) return true
    pending.delete(reply.id)
    clearTimeout(item.timer)
    if (reply.ok) item.resolve(reply.value)
    else item.reject(new Error(reply.error || '采集页执行失败'))
    return true
  })
  ipcMain.handle(IPC.captureChanged, (event, raw: unknown) => {
    if (event.sender !== captureContents) return false
    const payload = raw as CaptureChangedEvent
    const waiter = changeWaiters.get(payload.token)
    if (!waiter) return true
    changeWaiters.delete(payload.token)
    clearTimeout(waiter.timer)
    waiter.resolve(payload)
    return true
  })
}

/** 采集窗口关闭或流停止时，让所有等待中的调用立即失败而不是挂到超时。 */
function rejectAllWaiters(error: Error): void {
  for (const item of pending.values()) {
    clearTimeout(item.timer)
    item.reject(error)
  }
  pending.clear()
  for (const waiter of changeWaiters.values()) {
    clearTimeout(waiter.timer)
    waiter.reject(error)
  }
  changeWaiters.clear()
  if (readyWaiter) {
    const waiter = readyWaiter
    readyWaiter = undefined
    clearTimeout(waiter.timer)
    waiter.reject(error)
  }
}

function callRenderer<T>(win: BrowserWindow, body: CaptureCommandBody, timeoutMs: number): Promise<T> {
  if (win.isDestroyed() || !captureContents || captureContents !== win.webContents) return Promise.reject(new Error('采集页不可用'))
  const id = requestSeq++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('采集页响应超时'))
    }, timeoutMs)
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
    try {
      win.webContents.send(IPC.captureCommand, { ...body, id })
    } catch (error) {
      pending.delete(id)
      clearTimeout(timer)
      reject(toError(error))
    }
  })
}

async function createCaptureWindow(): Promise<BrowserWindow> {
  registerIpc()
  const win = new BrowserWindow({
    width: 2,
    height: 2,
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 隐藏窗口默认会被 Chromium 降频甚至暂停视频帧，必须关闭后台节流
      backgroundThrottling: false,
      additionalArguments: ipcNamespaceArguments([]),
    },
  })
  // closed 触发时窗口已销毁，不能再访问 win.webContents，必须提前保存引用
  const contents = win.webContents
  captureContents = contents
  win.on('closed', () => {
    if (captureContents !== contents) return
    captureContents = undefined
    // 活动流对应的窗口不是被我们主动停掉（主动停时 active 已清空）就进入冷却，短暂不再尝试启动
    if (active?.window === win) {
      active = undefined
      failedUntil = Date.now() + STREAM_FAIL_COOLDOWN_MS
    }
    rejectAllWaiters(new Error('采集窗口已关闭'))
  })
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      readyWaiter = undefined
      reject(new Error('采集页加载超时'))
    }, STREAM_READY_TIMEOUT_MS)
    readyWaiter = { resolve, reject, timer }
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const loaded = devUrl ? win.loadURL(`${devUrl}/capture.html`) : win.loadFile(join(__dirname, '../renderer/capture.html'))
  try {
    await Promise.all([loaded, ready])
  } catch (error) {
    if (readyWaiter) {
      const waiter = readyWaiter
      readyWaiter = undefined
      clearTimeout(waiter.timer)
    }
    if (!win.isDestroyed()) win.destroy()
    throw toError(error)
  }
  return win
}

async function startStream(displayId: number): Promise<ActiveStream | undefined> {
  const bounds = displayBounds(displayId)
  if (!bounds) return undefined
  // 只需要 source.id，缩略图给最小尺寸；真正画面由采集页的 MediaStream 提供
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
  const source = sources.find(item => item.display_id === String(displayId))
  if (!source) return undefined
  const win = await createCaptureWindow()
  try {
    const started = await callRenderer<CaptureStartResult | undefined>(win, { type: 'start', sourceId: source.id, bounds }, STREAM_START_TIMEOUT_MS)
    if (!started || started.frameWidth <= 0 || started.frameHeight <= 0) throw new Error('采集页未返回有效视频帧')
    return { displayId, signature: displaySignature(), window: win }
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw toError(error)
  }
}

function streamHealthy(stream: ActiveStream): boolean {
  return !stream.window.isDestroyed() && stream.signature === displaySignature() && Boolean(displayBounds(stream.displayId))
}

function touchIdle(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    idleTimer = undefined
    stopStreamInternal()
  }, STREAM_IDLE_MS)
}

function stopStreamInternal(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = undefined
  }
  const stream = active
  active = undefined
  rejectAllWaiters(new Error('采集流已停止'))
  if (stream && !stream.window.isDestroyed()) {
    try {
      stream.window.webContents.send(IPC.captureCommand, { id: requestSeq++, type: 'stop' })
    } catch { /* 窗口正在销毁时忽略 */ }
    stream.window.destroy()
  }
}

function failStream(): void {
  failedUntil = Date.now() + STREAM_FAIL_COOLDOWN_MS
  stopStreamInternal()
}

/** 任务结束或租约释放时调用：立即停止采集并关闭隐藏窗口；下次任务可重新尝试启动。 */
export function stopCaptureStream(): void {
  failedUntil = 0
  stopStreamInternal()
}

/** 确保目标显示器有一路健康的视频流；失败返回 false，调用方走静态截图回退。 */
export async function ensureCaptureStream(displayId: number): Promise<boolean> {
  if (Date.now() < failedUntil) return false
  if (active && active.displayId === displayId && streamHealthy(active)) {
    touchIdle()
    return true
  }
  if (starting) {
    await starting.catch(() => undefined)
    if (active && active.displayId === displayId && streamHealthy(active)) {
      touchIdle()
      return true
    }
    return false
  }
  if (active) stopStreamInternal()
  const task = (async () => {
    try {
      return await startStream(displayId)
    } catch (error) {
      console.warn('[desktop-stream] 启动视频流失败，30 秒内回退静态采集：', toError(error).message)
      failedUntil = Date.now() + STREAM_FAIL_COOLDOWN_MS
      return undefined
    }
  })()
  starting = task
  const stream = await task
  if (starting === task) starting = undefined
  if (!stream) {
    stopStreamInternal()
    return false
  }
  active = stream
  touchIdle()
  return true
}

/** 动作前让采集页把当前视频帧记为基线；返回的 token 用于等待变化事件。 */
export async function armCaptureStream(displayId: number, timeoutMs: number, point?: StreamPoint): Promise<number | undefined> {
  if (!(await ensureCaptureStream(displayId)) || !active) return undefined
  const stream = active
  const token = requestSeq++
  try {
    await callRenderer<unknown>(stream.window, { type: 'arm', token, timeoutMs, ...(point ? { point } : {}) }, STREAM_ARM_TIMEOUT_MS)
    touchIdle()
    return token
  } catch (error) {
    console.warn('[desktop-stream] 设置变化基线失败，回退静态采集：', toError(error).message)
    failStream()
    return undefined
  }
}

/** 等待采集页报「画面已变化/无变化」；返回 undefined 表示采集页没回执（调用方不写变化判定）。 */
export function waitCaptureChange(token: number, timeoutMs: number, signal?: AbortSignal): Promise<{ changed: boolean; waitedMs: number } | undefined> {
  try {
    signal?.throwIfAborted()
  } catch (error) {
    return Promise.reject(error)
  }
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      changeWaiters.delete(token)
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      reject(signal?.reason ?? new Error('任务已取消'))
    }
    timer = setTimeout(() => {
      cleanup()
      resolve(undefined)
    }, timeoutMs + CHANGE_EVENT_MARGIN_MS)
    changeWaiters.set(token, {
      resolve: (event) => {
        cleanup()
        resolve({ changed: event.changed, waitedMs: event.waitedMs })
      },
      reject: (error) => {
        cleanup()
        reject(error)
      },
      timer,
    })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function decodeDataUrl(value: string): Buffer | undefined {
  const index = value.indexOf(',')
  if (index < 0) return undefined
  const buffer = Buffer.from(value.slice(index + 1), 'base64')
  return buffer.length ? buffer : undefined
}

function regionWithin(region: CaptureRegion, bounds: CaptureRegion): boolean {
  return [region.x, region.y, region.width, region.height].every(Number.isFinite)
    && region.width > 0 && region.height > 0
    && region.x >= bounds.x && region.y >= bounds.y
    && region.x + region.width <= bounds.x + bounds.width
    && region.y + region.height <= bounds.y + bounds.height
}

/**
 * 从当前视频帧取图并落盘，结果格式与 screen.capture 完全一致；失败返回 undefined 由调用方回退。
 */
export async function grabCaptureStream(options: {
  displayId: number
  region?: CaptureRegion
  windowRect?: CaptureRegion
  viewOnly: boolean
  maxWidth: number
  dataDir: string
  id: number
  actionSeq: number
}): Promise<{ output: ImageToolOutput; meta: CaptureMeta } | undefined> {
  if (!(await ensureCaptureStream(options.displayId)) || !active) return undefined
  const stream = active
  const bounds = displayBounds(stream.displayId)
  if (!bounds) return undefined
  let windowRect: CaptureRegion | undefined
  if (options.windowRect) {
    windowRect = intersectRegions(options.windowRect, bounds)
    // 区域非法时交给调用方回退静态路径，由那边抛出带完整范围的错误信息
    if (!windowRect) return undefined
  }
  const requested = options.region ?? windowRect ?? bounds
  if (!regionWithin(requested, bounds)) return undefined
  try {
    const grab = await callRenderer<CaptureGrabResult>(stream.window, { type: 'grab', region: requested, maxWidth: options.maxWidth }, STREAM_GRAB_TIMEOUT_MS)
    const fileJpeg = decodeDataUrl(grab.file)
    const modelJpeg = grab.image ? decodeDataUrl(grab.image) : fileJpeg
    if (!fileJpeg || !modelJpeg) throw new Error('取图结果不是有效图像')
    const expectedWidth = Math.min(requested.width, options.maxWidth)
    if (!Number.isFinite(grab.width) || !Number.isFinite(grab.height) || grab.height <= 0 || Math.abs(grab.width - expectedWidth) > 2) {
      throw new Error('取图尺寸异常')
    }
    touchIdle()
    const clipped = Boolean(windowRect && options.windowRect && (windowRect.width < options.windowRect.width || windowRect.height < options.windowRect.height))
    return await finishCapture({
      id: options.id,
      actionSeq: options.actionSeq,
      displayId: stream.displayId,
      region: requested,
      displayBounds: bounds,
      visual: { width: grab.width, height: grab.height },
      windowRect: options.windowRect && !options.region ? options.windowRect : undefined,
      viewOnly: options.viewOnly,
      hasRegion: options.region !== undefined,
      clipped,
      fileJpeg,
      modelJpeg,
      dataDir: options.dataDir,
      foreground: foregroundHandle(),
      displaySignature: displaySignature(),
    })
  } catch (error) {
    console.warn('[desktop-stream] 取图失败，回退静态采集：', toError(error).message)
    failStream()
    return undefined
  }
}
