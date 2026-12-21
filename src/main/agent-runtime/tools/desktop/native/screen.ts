import { desktopCapturer, screen, type Display, type NativeImage } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ImageToolOutput } from '../../types.js'
import { CHANGE_TIMEOUT_MS, diffRatiosPixels, focusRectForPoint, isChangeSignificant } from '../../../../../shared/frame-diff.js'
import { waitMs } from './queue.js'
import { foregroundHandle, listWindows } from './windows.js'

export interface CaptureRegion { x: number; y: number; width: number; height: number }
/**
 * 一张截图的元信息。`region` 是这张图覆盖的**显示器绝对物理区域**，
 * 模型给的所有坐标都是这张图自己的视觉图像素，换算只在主进程做。
 */
export interface CaptureMeta {
  id: number
  region: CaptureRegion
  visual: { width: number; height: number }
  /** 所属显示器的绝对物理区域与 id，坐标纠错要用 */
  displayBounds: CaptureRegion
  displayId: number
  /** 窗口图记下当时的窗口矩形，用于判断操作期间窗口是否移动 */
  windowRect?: CaptureRegion
  /** 放大查看图：只供阅读，不能作为点击基准（否则裁剪原点会把模型带偏） */
  viewOnly: boolean
  displaySignature: string
  foreground: string
  actionSeq: number
}

function physicalBounds(display: Display): CaptureRegion {
  const top = screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y })
  return { x: top.x, y: top.y, width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) }
}
export function displaySignature(): string {
  return JSON.stringify(screen.getAllDisplays().map(item => ({ id: item.id, bounds: physicalBounds(item), scaleFactor: item.scaleFactor })))
}
/** 物理矩形（虚拟屏坐标）所属的显示器 id：中心点转 DIP 后就近匹配，多屏负坐标同样适用。 */
export function displayForRect(rect: { x: number; y: number; width: number; height: number }): number {
  const dip = screen.screenToDipPoint({ x: rect.x + Math.floor(rect.width / 2), y: rect.y + Math.floor(rect.height / 2) })
  return screen.getDisplayNearestPoint(dip).id
}
/** 目标窗口所在的显示器 id；最小化窗口的 rect 无效，就近匹配只会得到离屏外最近的主屏。 */
export function displayForHwnd(hwnd: string): number {
  const window = listWindows().find(item => item.hwnd === hwnd)
  if (!window) throw new Error('找不到目标窗口，请先 focus_window')
  return displayForRect(window.rect)
}
export function windowRectFor(hwnd: string): CaptureRegion | undefined {
  return listWindows().find(item => item.hwnd === hwnd)?.rect
}
/** 显示器在系统清单里的序号（1 起）与总数，给模型多屏感知用。 */
export function displayOrdinal(id: number): string {
  const displays = screen.getAllDisplays()
  const index = displays.findIndex(item => item.id === id)
  return `${index < 0 ? '?' : index + 1}/${displays.length}`
}
/** 全部显示器清单（序号、id、是否主屏、物理区域），list_windows 顶层信息用。 */
export function listDisplays(): Array<{ ordinal: number; id: number; primary: boolean; bounds: CaptureRegion }> {
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((item, index) => ({ ordinal: index + 1, id: item.id, primary: item.id === primaryId, bounds: physicalBounds(item) }))
}
export function displayBounds(id: number): CaptureRegion | undefined {
  const display = screen.getAllDisplays().find(item => item.id === id)
  return display ? physicalBounds(display) : undefined
}
export function mapVisualPoint(meta: CaptureMeta, x: number, y: number): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= meta.visual.width || y >= meta.visual.height) throw new Error('坐标超出视觉图')
  return { x: Math.round(meta.region.x + x * meta.region.width / meta.visual.width), y: Math.round(meta.region.y + y * meta.region.height / meta.visual.height) }
}
export function intersectRegions(a: CaptureRegion, b: CaptureRegion): CaptureRegion | undefined {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= x || bottom <= y) return undefined
  return { x, y, width: right - x, height: bottom - y }
}

export interface CaptureFinishInput {
  id: number
  actionSeq: number
  displayId: number
  /** 这张图覆盖的显示器绝对物理区域 */
  region: CaptureRegion
  displayBounds: CaptureRegion
  /** 视觉图（发给模型）的尺寸 */
  visual: { width: number; height: number }
  /** 仅窗口图记录当时的窗口矩形，用于判断操作期间窗口是否移动 */
  windowRect?: CaptureRegion
  viewOnly: boolean
  /** 是否由 screenshot.region 指定的放大查看图（只影响标题文案） */
  hasRegion: boolean
  clipped?: boolean
  /** 落盘用的 JPEG（原分辨率裁剪） */
  fileJpeg: Buffer
  /** 发给模型的 JPEG（视觉尺寸） */
  modelJpeg: Buffer
  dataDir: string
  foreground: string
  displaySignature: string
}

/**
 * 截图落盘与元信息/文案拼装的唯一入口：
 * desktopCapturer 静态截图与采集页视频帧取图都从这里产出同样格式的结果。
 */
export async function finishCapture(input: CaptureFinishInput): Promise<{ output: ImageToolOutput; meta: CaptureMeta }> {
  const dir = join(input.dataDir, 'screenshots')
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${String(input.id).padStart(3, '0')}.jpg`)
  await writeFile(path, input.fileJpeg)
  const meta: CaptureMeta = {
    id: input.id, region: input.region, visual: input.visual,
    displayBounds: input.displayBounds, displayId: input.displayId,
    ...(input.windowRect ? { windowRect: input.windowRect } : {}),
    viewOnly: input.viewOnly,
    displaySignature: input.displaySignature, foreground: input.foreground, actionSeq: input.actionSeq,
  }
  const kind = meta.viewOnly ? '放大查看图·不可点击' : input.hasRegion ? '区域图·可点击' : input.windowRect ? '窗口图·可点击' : '显示器图·可点击'
  const clipped = input.clipped === true
  const text = [
    `[截图 #${meta.id}｜${kind}] 本图 ${input.visual.width}×${input.visual.height}，坐标取 (0,0)–(${input.visual.width - 1},${input.visual.height - 1}) 的像素`,
    `覆盖屏幕物理区域 x=${input.region.x},y=${input.region.y},w=${input.region.width},h=${input.region.height}｜显示器 ${displayOrdinal(input.displayId)}`,
    `动作序号 ${input.actionSeq}｜前台窗口 ${meta.foreground}`,
    clipped ? '窗口部分超出显示器，超出的部分没有截入' : '',
    meta.viewOnly ? '这张图只用于看清细节，点击请用最近一张可点击截图' : '',
    `已存 ${path}`,
  ].filter(Boolean).join('｜')
  return { output: { text, image: { mediaType: 'image/jpeg', data: input.modelJpeg.toString('base64') } }, meta }
}
async function sourceFor(display: Display, thumbnailSize: { width: number; height: number }) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  const source = sources.find(item => item.display_id === String(display.id))
  if (!source || source.thumbnail.isEmpty()) throw new Error('无法取得目标显示器画面')
  return source
}

export async function capture(options: {
  display?: number
  /** 绝对物理坐标；必须在显示器内 */
  region?: CaptureRegion
  /** 绝对物理坐标的窗口矩形：作为默认裁剪区域，与显示器求交 */
  windowRect?: CaptureRegion
  viewOnly?: boolean
  maxWidth: number
  dataDir: string
  id: number
  actionSeq: number
}): Promise<{ output: ImageToolOutput; meta: CaptureMeta }> {
  const displays = screen.getAllDisplays()
  const display = options.display === undefined ? screen.getPrimaryDisplay() : displays.find(item => item.id === options.display)
  if (!display) throw new Error('找不到显示器')
  const bounds = physicalBounds(display)
  let windowRect: CaptureRegion | undefined
  if (options.windowRect) {
    windowRect = intersectRegions(options.windowRect, bounds)
    if (!windowRect) throw new Error('目标窗口不在这块显示器上，请用 list_windows 确认 display 后重试')
  }
  const requested = options.region ?? windowRect ?? bounds
  if (![requested.x, requested.y, requested.width, requested.height].every(Number.isFinite) || requested.width <= 0 || requested.height <= 0 || requested.x < bounds.x || requested.y < bounds.y || requested.x + requested.width > bounds.x + bounds.width || requested.y + requested.height > bounds.y + bounds.height) {
    throw new Error(`截图区域超出显示器：该显示器物理范围是 x ${bounds.x}..${bounds.x + bounds.width - 1}、y ${bounds.y}..${bounds.y + bounds.height - 1}，收到 x=${requested.x},y=${requested.y},w=${requested.width},h=${requested.height}`)
  }
  const source = await sourceFor(display, { width: bounds.width, height: bounds.height })
  const size = source.thumbnail.getSize()
  if (Math.abs(size.width - bounds.width) > 2 || Math.abs(size.height - bounds.height) > 2) throw new Error(`截图分辨率与物理坐标不一致：${size.width}×${size.height} / ${bounds.width}×${bounds.height}`)
  const crop = source.thumbnail.crop({ x: requested.x - bounds.x, y: requested.y - bounds.y, width: requested.width, height: requested.height })
  const visual = requested.width > options.maxWidth ? crop.resize({ width: options.maxWidth, quality: 'good' }) : crop
  const visualSize = visual.getSize()
  const clipped = Boolean(windowRect && options.windowRect && (windowRect.width < options.windowRect.width || windowRect.height < options.windowRect.height))
  return finishCapture({
    id: options.id, actionSeq: options.actionSeq, displayId: display.id,
    region: requested, displayBounds: bounds, visual: visualSize,
    windowRect: options.windowRect && !options.region ? options.windowRect : undefined,
    viewOnly: options.viewOnly === true,
    hasRegion: options.region !== undefined,
    clipped,
    fileJpeg: crop.toJPEG(80),
    modelJpeg: visual.toJPEG(65),
    dataDir: options.dataDir,
    foreground: foregroundHandle(),
    displaySignature: displaySignature(),
  })
}

const THUMB_WIDTH = 640

/** 低分辨率缩略图：只在主进程内做前后比对，不发给模型。 */
export async function thumbFor(displayId: number): Promise<NativeImage | undefined> {
  const display = screen.getAllDisplays().find(item => item.id === displayId)
  if (!display) return undefined
  const bounds = physicalBounds(display)
  const scale = Math.min(1, THUMB_WIDTH / Math.max(1, bounds.width))
  const source = await sourceFor(display, { width: Math.max(64, Math.round(bounds.width * scale)), height: Math.max(64, Math.round(bounds.height * scale)) })
  return source.thumbnail
}

/** 两张同尺寸缩略图的像素差异比例（按 2 像素步长采样，可限定在 rect 内）。尺寸不同视为全变。 */
export function diffRatio(a: NativeImage, b: NativeImage, rect?: CaptureRegion): number {
  const sa = a.getSize()
  const sb = b.getSize()
  if (!sa.width || !sa.height || sa.width !== sb.width || sa.height !== sb.height) return 1
  const ratios = diffRatiosPixels(a.toBitmap(), b.toBitmap(), sa.width, sa.height, rect)
  return rect ? ratios.local : ratios.global
}

/**
 * desktopCapturer 回退路径：动作后在本进程内轮询缩略图，判断操作是否让界面发生了变化。
 * 这是「不把截图交给模型判断生效与否」的替代通道：结果只是一句话，不产生图片。
 * 既看动作点附近的局部变化（对勾选、弹窗等高敏感），也看整屏变化（兜底：点菜单导致远端区域变化）。
 * 视频流可用时由采集页按帧完成同样的判定（见 stream.ts）。
 */
export async function waitForChange(displayId: number, before: NativeImage, signal: AbortSignal | undefined, options?: { timeoutMs?: number; point?: { x: number; y: number }; radius?: number }): Promise<{ changed: boolean; waitedMs: number }> {
  const timeoutMs = options?.timeoutMs ?? CHANGE_TIMEOUT_MS
  const start = Date.now()
  signal?.throwIfAborted()
  const display = screen.getAllDisplays().find(item => item.id === displayId)
  const size = before.getSize()
  let focus: CaptureRegion | undefined
  if (display && options?.point && size.width > 0) {
    focus = focusRectForPoint(options.point, physicalBounds(display), size.width, size.height, options.radius)
  }
  const baseline = before.toBitmap()
  while (Date.now() - start < timeoutMs) {
    await waitMs(150, signal)
    try {
      const next = await thumbFor(displayId)
      if (!next) continue
      const nextSize = next.getSize()
      if (nextSize.width !== size.width || nextSize.height !== size.height) {
        if (nextSize.width > 0 && nextSize.height > 0) return { changed: true, waitedMs: Date.now() - start }
        continue
      }
      if (isChangeSignificant(diffRatiosPixels(baseline, next.toBitmap(), size.width, size.height, focus))) {
        return { changed: true, waitedMs: Date.now() - start }
      }
    } catch { /* 截图瞬时失败忽略，继续等到超时 */ }
  }
  return { changed: false, waitedMs: timeoutMs }
}
