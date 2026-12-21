import { IPC } from '@shared/channels'
import type { CaptureBounds, CaptureChangedEvent, CaptureCommand, CaptureGrabResult, CaptureReply, CaptureStartResult } from '@shared/capture'
import { DIFF_FOCUS_RADIUS, diffRatiosPixels, focusRectForPoint, isChangeSignificant, type DiffRect } from '@shared/frame-diff'

/**
 * 隐藏采集窗口的页面侧实现：
 * - 用 getUserMedia 拿到目标显示器的桌面 MediaStream，<video> 持续解码；
 * - 帧差小图按 640 长边（与主进程静态回退路径一致）逐帧与基线比对；
 * - 取图时把当前帧按物理区域裁剪，一次性编码 JPEG 回传（原分辨率落盘、缩放图给模型）。
 *
 * 页面本身不可见，所有结果通过 preload 通用 invoke 回主进程（见 shared/capture.ts）。
 */

/** 帧差小图宽度：与主进程 thumbFor 的缩略图宽度一致，保证两套路径阈值口径相同。 */
const DIFF_THUMB_WIDTH = 640
/** 超过该时长没有新帧就认为视频流已卡死，取图失败让主进程回退静态采集。 */
const STALE_FRAME_MS = 1000
/** 隐藏窗口下 requestVideoFrameCallback 可能不触发，用轻量定时器兜底检查新帧与帧差。 */
const BACKUP_POLL_MS = 40

interface ArmedState {
  token: number
  baseline: Uint8ClampedArray
  focus?: DiffRect
  startedAt: number
  timeoutMs: number
  timer: ReturnType<typeof setTimeout>
}

let stream: MediaStream | undefined
let video: HTMLVideoElement | undefined
let bounds: CaptureBounds = { x: 0, y: 0, width: 0, height: 0 }
let smallCtx: CanvasRenderingContext2D | undefined
let smallWidth = 0
let smallHeight = 0
let armed: ArmedState | undefined
let pollTimer: ReturnType<typeof setInterval> | undefined
let lastFrameAt = 0
let lastMediaTime = -1

/** 入口调用：注册主进程命令监听并上报页面就绪。 */
export function startDesktopCaptureHost(): void {
  window.parallax.on(IPC.captureCommand, (...args) => {
    const command = args[0] as CaptureCommand | undefined
    if (!command) return
    void handleCommand(command)
  })
  void window.parallax.invoke(IPC.captureReady).catch(() => undefined)
}

async function handleCommand(command: CaptureCommand): Promise<void> {
  let reply: CaptureReply
  try {
    const value = await execute(command)
    reply = value === undefined ? { id: command.id, ok: true } : { id: command.id, ok: true, value }
  } catch (error) {
    reply = { id: command.id, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  await window.parallax.invoke(IPC.captureReply, reply).catch(() => undefined)
}

function execute(command: CaptureCommand): Promise<unknown> | unknown {
  switch (command.type) {
    case 'start':
      return startStream(command.sourceId, command.bounds)
    case 'stop':
      stopStream()
      return undefined
    case 'arm':
      return arm(command.token, command.timeoutMs, command.point)
    case 'grab':
      return grab(command.region, command.maxWidth)
  }
}

function waitUntil(check: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const tick = (): void => {
      if (check()) {
        resolve()
        return
      }
      if (performance.now() - start >= timeoutMs) {
        reject(new Error('等待视频帧超时'))
        return
      }
      setTimeout(tick, 20)
    }
    tick()
  })
}

async function startStream(sourceId: string, displayBounds: CaptureBounds): Promise<CaptureStartResult> {
  stopStream()
  const media = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
      },
    } as unknown as MediaTrackConstraints,
  })
  const element = document.createElement('video')
  element.muted = true
  element.playsInline = true
  element.autoplay = true
  element.srcObject = media
  stream = media
  video = element
  bounds = { ...displayBounds }
  try {
    await element.play()
    await waitUntil(() => element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0, 2000)
  } catch (error) {
    stopStream()
    throw error
  }
  const canvas = document.createElement('canvas')
  smallWidth = Math.min(DIFF_THUMB_WIDTH, Math.max(1, bounds.width))
  smallHeight = Math.max(1, Math.round(bounds.height * smallWidth / Math.max(1, bounds.width)))
  canvas.width = smallWidth
  canvas.height = smallHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    stopStream()
    throw new Error('无法创建帧差画布')
  }
  smallCtx = ctx
  lastFrameAt = performance.now()
  lastMediaTime = element.currentTime
  scheduleFrameCallback(element)
  pollTimer = setInterval(pollFrame, BACKUP_POLL_MS)
  return { frameWidth: element.videoWidth, frameHeight: element.videoHeight }
}

function scheduleFrameCallback(element: HTMLVideoElement): void {
  const target = element as HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number }
  if (typeof target.requestVideoFrameCallback !== 'function') return
  target.requestVideoFrameCallback(() => {
    if (video !== element) return
    lastFrameAt = performance.now()
    checkArmed()
    scheduleFrameCallback(element)
  })
}

function pollFrame(): void {
  const element = video
  if (!element || element.readyState < 2) return
  if (element.currentTime !== lastMediaTime) {
    lastMediaTime = element.currentTime
    lastFrameAt = performance.now()
  }
  checkArmed()
}

function cancelArmed(): void {
  if (!armed) return
  clearTimeout(armed.timer)
  armed = undefined
}

function stopStream(): void {
  cancelArmed()
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
  if (video) {
    try {
      video.pause()
    } catch { /* 页面卸载期间忽略 */ }
    video.srcObject = null
    video = undefined
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
    stream = undefined
  }
  smallCtx = undefined
  smallWidth = 0
  smallHeight = 0
  lastMediaTime = -1
}

function arm(token: number, timeoutMs: number, point?: { x: number; y: number }): { armed: true } {
  const element = video
  if (!element || !smallCtx || element.readyState < 2) throw new Error('视频流未就绪')
  cancelArmed()
  smallCtx.drawImage(element, 0, 0, smallWidth, smallHeight)
  const baseline = smallCtx.getImageData(0, 0, smallWidth, smallHeight).data
  const focus = point ? focusRectForPoint(point, bounds, smallWidth, smallHeight, DIFF_FOCUS_RADIUS) : undefined
  const state: ArmedState = {
    token,
    baseline: new Uint8ClampedArray(baseline),
    focus,
    startedAt: performance.now(),
    timeoutMs,
    timer: setTimeout(() => {
      if (armed?.token === token) finishArmed(false)
    }, timeoutMs),
  }
  armed = state
  return { armed: true }
}

function checkArmed(): void {
  const current = armed
  const element = video
  if (!current || !element || !smallCtx || element.readyState < 2) return
  if (performance.now() - current.startedAt >= current.timeoutMs) {
    finishArmed(false)
    return
  }
  smallCtx.drawImage(element, 0, 0, smallWidth, smallHeight)
  const frame = smallCtx.getImageData(0, 0, smallWidth, smallHeight).data
  if (isChangeSignificant(diffRatiosPixels(current.baseline, frame, smallWidth, smallHeight, current.focus))) {
    finishArmed(true)
  }
}

function finishArmed(changed: boolean): void {
  const current = armed
  if (!current) return
  armed = undefined
  clearTimeout(current.timer)
  const event: CaptureChangedEvent = {
    token: current.token,
    changed,
    waitedMs: Math.round(performance.now() - current.startedAt),
  }
  void window.parallax.invoke(IPC.captureChanged, event).catch(() => undefined)
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

async function grab(region: CaptureBounds, maxWidth: number): Promise<CaptureGrabResult> {
  const element = video
  if (!element || element.readyState < 2 || !element.videoWidth || !element.videoHeight) throw new Error('视频流未就绪')
  if (performance.now() - lastFrameAt > STALE_FRAME_MS) throw new Error('视频流没有新帧')
  // 物理区域 → 视频帧像素（视频帧分辨率通常等于物理分辨率，这里按比例兼容缩放屏）
  const scaleX = element.videoWidth / Math.max(1, bounds.width)
  const scaleY = element.videoHeight / Math.max(1, bounds.height)
  const sx = Math.max(0, (region.x - bounds.x) * scaleX)
  const sy = Math.max(0, (region.y - bounds.y) * scaleY)
  const sw = Math.max(1, region.width * scaleX)
  const sh = Math.max(1, region.height * scaleY)
  const fileCanvas = createCanvas(region.width, region.height)
  const fileCtx = fileCanvas.getContext('2d')
  if (!fileCtx) throw new Error('无法创建取图画布')
  fileCtx.drawImage(element, sx, sy, sw, sh, 0, 0, region.width, region.height)
  const file = fileCanvas.toDataURL('image/jpeg', 0.8)
  if (region.width <= maxWidth) return { file, width: region.width, height: region.height }
  const visualWidth = maxWidth
  const visualHeight = Math.max(1, Math.round(region.height * maxWidth / region.width))
  const visualCanvas = createCanvas(visualWidth, visualHeight)
  const visualCtx = visualCanvas.getContext('2d')
  if (!visualCtx) throw new Error('无法创建取图画布')
  visualCtx.drawImage(fileCanvas, 0, 0, region.width, region.height, 0, 0, visualWidth, visualHeight)
  return { file, image: visualCanvas.toDataURL('image/jpeg', 0.65), width: visualWidth, height: visualHeight }
}
