import type { NativeImage } from 'electron'
import type { ImageToolOutput, ToolDefinition, ToolContext, ToolRegistry } from './types.js'
import { desktopQueue, waitMs } from './desktop/native/queue.js'
import {
  capture, displayBounds, displayForHwnd, displayForRect, displaySignature, listDisplays,
  mapVisualPoint, thumbFor, waitForChange, windowRectFor,
  type CaptureMeta, type CaptureRegion,
} from './desktop/native/screen.js'
import { click, drag, moveTo, pressKeys, scroll, typeText } from './desktop/native/input.js'
import { armCaptureStream, ensureCaptureStream, grabCaptureStream, stopCaptureStream, waitCaptureChange } from './desktop/native/stream.js'
import { focusWindow, foregroundHandle, listWindows, type WindowInfo } from './desktop/native/windows.js'
import { CHANGE_TIMEOUT_MS } from '../../../shared/frame-diff.js'

/**
 * Windows 桌面操作工具：注册为懒加载的 `desktop` 工具组，主 Agent 经 load_tools 按需加载，
 * Bot 需在工具白名单里显式声明。
 *
 * 三条不可省的约束：
 * - 独占组 `desktop`：同一批工具调用按声明顺序串行执行，截图序号与动作序号不会互相踩踏；
 * - 桌面租约：同一时刻只允许一个任务操作桌面，避免多个 Bot 任务互抢前台窗口；
 * - 坐标契约：模型给的一切坐标都是**那张截图自己的视觉图像素**（左上角 0,0），
 *   屏幕物理坐标、显示器相对坐标都只在主进程内部出现。越界时按屏幕绝对坐标自动纠错。
 *
 * 动作生效与否不靠模型再看图：动作工具在本地比对前后画面、比对窗口状态，
 * 返回「画面是否变化 + 窗口回执 + 操作后的新截图」，模型因此不需要额外截一张图确认。
 * 采集优先走隐藏采集窗口的视频流（帧差按帧计算、截图直接取当前帧），
 * 流不可用时回退到 desktopCapturer 的静态缩略图比对与截图。
 */
export const DESKTOP_EXCLUSIVE_GROUP = 'desktop'

/** 会改变界面状态或焦点、导致旧截图失效的工具；执行后需要丢弃待发送的截图。 */
export const DESKTOP_ACTION_TOOLS: ReadonlySet<string> = new Set([
  'focus_window', 'keyboard_type', 'key_press', 'mouse_click', 'mouse_move', 'mouse_drag', 'mouse_scroll',
])

/** 租约空闲多久后允许其他任务接管：任务可能长时间做别的事，不能一直占着桌面。 */
const LEASE_IDLE_MS = 90_000
/** 单任务截图预算：超过说明任务已经卡住，继续截图只会烧步数与 token。 */
const SCREENSHOT_BUDGET = 40
const DEFAULT_MAX_WIDTH = 1440
const OBSERVE_MAX_WIDTH = 1440
/** 视频流判定画面已变化后，等界面动画基本落定再取新截图（替代原先固定的 waitAfterMs 默认等待）。 */
const STREAM_SETTLE_MS = 100
/** 同一物理坐标允许连续点击的次数，第 N+1 次直接拒绝。 */
const SAME_POINT_LIMIT = 2

interface ClickRecord { key: string; count: number }
interface DesktopState {
  captures: Map<number, CaptureMeta>
  nextId: number
  actionSeq: number
  target?: string
  screenshots: number
  lastClick?: ClickRecord
}
const states = new Map<string, DesktopState>()
let lease: { owner: string; at: number } | null = null

function state(ctx: ToolContext): DesktopState {
  let current = states.get(ctx.sessionId)
  if (!current) {
    current = { captures: new Map(), nextId: 1, actionSeq: 0, screenshots: 0 }
    states.set(ctx.sessionId, current)
  }
  return current
}

/** 任务结束（Bot 任务终态）时统一清理，避免状态与租约残留。 */
export function clearDesktopSession(sessionId: string): void {
  states.delete(sessionId)
  releaseDesktopSession(sessionId)
}

/** 只释放自己的租约：任务收尾在会话锁之外执行，必须校验 owner，不能误清下一任务的占用。 */
function releaseDesktopSession(sessionId: string): void {
  if (lease?.owner !== sessionId) return
  lease = null
  stopCaptureStream()
}

function acquireLease(ctx: ToolContext): void {
  const owner = ctx.sessionId
  const now = Date.now()
  if (lease && lease.owner !== owner && now - lease.at < LEASE_IDLE_MS) {
    throw new Error('桌面正在被其他任务占用，请等对方结束或稍后重试')
  }
  // 接管过期租约时顺手停掉旧任务的视频流
  if (lease && lease.owner !== owner) stopCaptureStream()
  lease = { owner, at: now }
}

function number(value: unknown, name: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${name} 必须在 ${min} 到 ${max} 之间（当前 ${String(value)}）`)
  return value
}

/**
 * 把模型给的坐标解析成截图视觉图坐标。
 * 越界时先尝试按「屏幕绝对物理坐标」换算——这是模型最常见的误用——换算成功就照常执行并附注，
 * 换算失败才报错，且报错里必须给出有效范围与该图覆盖的屏幕区域，让模型一次就能改对。
 */
function resolveVisualPoint(meta: CaptureMeta, rawX: number, rawY: number): { x: number; y: number; note: string } {
  const inside = rawX >= 0 && rawY >= 0 && rawX < meta.visual.width && rawY < meta.visual.height
  if (inside) return { x: rawX, y: rawY, note: '' }
  const vx = (rawX - meta.region.x) * meta.visual.width / meta.region.width
  const vy = (rawY - meta.region.y) * meta.visual.height / meta.region.height
  const converted = vx >= 0 && vy >= 0 && vx < meta.visual.width && vy < meta.visual.height
  if (converted) {
    return { x: Math.round(vx), y: Math.round(vy), note: `坐标已按屏幕物理坐标自动换算（${rawX},${rawY} → 视觉 ${Math.round(vx)},${Math.round(vy)}）` }
  }
  throw new Error(
    `坐标 (${rawX},${rawY}) 超出截图 #${meta.id}：本图 ${meta.visual.width}×${meta.visual.height}，有效 x 0..${meta.visual.width - 1}、y 0..${meta.visual.height - 1}；` +
    `该图对应屏幕区域 x=${meta.region.x},y=${meta.region.y},w=${meta.region.width},h=${meta.region.height}（显示器原点是 ${meta.displayBounds.x},${meta.displayBounds.y}）。` +
    '坐标必须取本图内的像素，左上角是 (0,0)；这张图仍然有效，直接改坐标重试即可，不需要重新截图。',
  )
}

function usableHint(s: DesktopState): string {
  const usable = [...s.captures.values()]
    .filter(item => !item.viewOnly && item.actionSeq === s.actionSeq)
    .sort((a, b) => b.id - a.id)[0]
  return usable ? `（当前可用：#${usable.id}）` : '（当前没有可用的可点击截图，请调用 screenshot）'
}

/** 校验截图归属与新鲜度，返回屏幕物理坐标。 */
function point(args: Record<string, unknown>, xKey: string, yKey: string, ctx: ToolContext): { at: { x: number; y: number }; note: string } {
  const s = state(ctx)
  const id = number(args.screenshotId, 'screenshotId', 1, 100000)
  const meta = s.captures.get(id)
  if (!meta) throw new Error(`截图 #${id} 不属于当前任务，请重新截图`)
  if (meta.viewOnly) throw new Error(`截图 #${id} 是放大查看图，不能作为点击基准；请用可点击的窗口截图操作${usableHint(s)}`)
  if (!s.target || meta.foreground !== s.target || foregroundHandle() !== s.target) throw new Error('目标窗口已变化，请重新聚焦并截图')
  if (meta.displaySignature !== displaySignature()) throw new Error('显示布局已变化，请重截')
  if (meta.actionSeq !== s.actionSeq) throw new Error(`截图 #${id} 已过期（期间执行过其他动作），请使用上一步返回的新截图或重新截图${usableHint(s)}`)
  if (meta.windowRect) {
    const now = windowRectFor(s.target)
    const moved = !now || Math.abs(now.x - meta.windowRect.x) > 2 || Math.abs(now.y - meta.windowRect.y) > 2 || Math.abs(now.width - meta.windowRect.width) > 2 || Math.abs(now.height - meta.windowRect.height) > 2
    if (moved) throw new Error(`截图 #${id} 之后目标窗口移动或缩放了，请重新截图`)
  }
  const visual = resolveVisualPoint(meta, number(args[xKey], xKey, -100000, 100000, 0), number(args[yKey], yKey, -100000, 100000, 0))
  const physical = mapVisualPoint(meta, visual.x, visual.y)
  const window = listWindows().find(item => item.hwnd === s.target)
  if (!window || physical.x < window.rect.x || physical.y < window.rect.y || physical.x >= window.rect.x + window.rect.width || physical.y >= window.rect.y + window.rect.height) {
    throw new Error('坐标不在目标窗口内；请聚焦正确窗口并重截')
  }
  return { at: physical, note: visual.note }
}

function requireTarget(ctx: ToolContext): string {
  const target = state(ctx).target
  if (!target || foregroundHandle() !== target) throw new Error('目标窗口未聚焦，请先调用 focus_window')
  return target
}
function action(ctx: ToolContext) { state(ctx).actionSeq++ }
function after(args: Record<string, unknown>, ctx: ToolContext, fallback: number) { return waitMs(number(args.waitAfterMs, 'waitAfterMs', 0, 3000, fallback), ctx.signal) }
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const coord = { type: 'number', description: '本张截图视觉图上的像素坐标，左上角为 (0,0)' }
const screenshotIdParam = { type: 'number', description: '截图序号（screenshot 或上一次动作返回的新截图）' }
const wait = { type: 'number', minimum: 0, maximum: 3000, description: '动作后额外等待毫秒数' }
const observeParam = { type: 'boolean', description: '动作后是否自动返回新截图与变化判定，默认 true；连续同屏操作可保持默认，不需要再手动 screenshot' }

interface WindowSnapshot { foreground: string; title: string; windows: Map<string, string> }

function snapshotWindows(): { list: WindowInfo[]; snapshot: WindowSnapshot } {
  const list = listWindows()
  return { list, snapshot: { foreground: foregroundHandle(), title: '', windows: new Map(list.map(item => [item.hwnd, item.title])) } }
}

/** 动作后的窗口级回执：新窗口、关窗、标题变化、前台切换。不产生图片。 */
function windowReceipt(before: WindowSnapshot): string {
  const after = snapshotWindows()
  const parts: string[] = []
  for (const [hwnd, title] of after.snapshot.windows) if (!before.windows.has(hwnd)) parts.push(`出现新窗口「${title}」`)
  for (const [hwnd, title] of before.windows) if (!after.snapshot.windows.has(hwnd)) parts.push(`窗口已关闭「${title}」`)
  if (after.snapshot.foreground !== before.foreground) {
    parts.push(`前台窗口变为「${after.snapshot.windows.get(after.snapshot.foreground) ?? after.snapshot.foreground}」`)
  }
  return parts.join('；')
}

/** 动作前的上下文：显示器、窗口快照；失败即说明目标窗口已不可用。 */
function actionContext(ctx: ToolContext): { display: number; snapshot: WindowSnapshot } {
  const s = state(ctx)
  const target = s.target
  if (!target) throw new Error('目标窗口未聚焦，请先调用 focus_window')
  const { list, snapshot } = snapshotWindows()
  const window = list.find(item => item.hwnd === target)
  if (!window) throw new Error('找不到目标窗口，请重新 focus_window')
  snapshot.title = window.title
  return { display: displayForRect(window.rect), snapshot }
}

/** 动作前抓一张本地缩略图作为「变化基线」，失败不影响动作执行。 */
async function baseline(display: number): Promise<NativeImage | undefined> {
  try { return await thumbFor(display) } catch { return undefined }
}

interface ChangeBaseline { before?: NativeImage; streamToken?: number }

/**
 * 动作前准备变化基线：优先让采集页把当前视频帧记为基线（几乎零耗时），
 * 视频流不可用或启动失败时回退到静态缩略图。
 */
async function armChange(display: number, point?: { x: number; y: number }): Promise<ChangeBaseline> {
  const streamToken = await armCaptureStream(display, CHANGE_TIMEOUT_MS, point)
  if (streamToken !== undefined) return { streamToken }
  return { before: await baseline(display) }
}

function optionalWaitAfter(args: Record<string, unknown>): number | undefined {
  if (args.waitAfterMs === undefined) return undefined
  return number(args.waitAfterMs, 'waitAfterMs', 0, 3000)
}

/**
 * 动作执行后的统一收尾：本地比对画面变化 → 拼窗口回执 → 可选返回操作后的新截图。
 * `observe` 关闭时只返回文本，模型需要下一步操作时得自己截图。
 * 视频流路径下：变化已由采集页按帧确认，默认只等短暂稳定再取图；未显式传 waitAfterMs 时不再固定等待。
 */
async function afterAction(ctx: ToolContext, options: {
  actionText: string
  observe: boolean
  before?: NativeImage
  streamToken?: number
  display: number
  windowBefore: WindowSnapshot
  /** 模型显式传入的 waitAfterMs；未传为 undefined */
  waitAfterMs?: number
  /** 静态回退路径（或 observe=false）下的默认等待时长 */
  fallbackWaitMs: number
  /** 鼠标动作的落点：局部像素比对以它为中心，对勾选/弹窗这类小变化更敏感 */
  point?: { x: number; y: number }
}): Promise<unknown> {
  let changeText = ''
  let settleMs = 0
  if (options.observe) {
    let change: { changed: boolean; waitedMs: number } | undefined
    if (options.streamToken !== undefined) {
      try {
        change = await waitCaptureChange(options.streamToken, CHANGE_TIMEOUT_MS, ctx.signal)
      } catch (error) {
        // 任务取消照常向上抛；采集页中途异常只当作「变化未知」，继续走截图回退
        if (ctx.signal?.aborted) throw error
        change = undefined
      }
      if (options.waitAfterMs === undefined && change?.changed) settleMs = STREAM_SETTLE_MS
    } else if (options.before) {
      change = await waitForChange(options.display, options.before, ctx.signal, { timeoutMs: CHANGE_TIMEOUT_MS, point: options.point })
    }
    if (change) {
      changeText = change.changed
        ? `画面已变化（${change.waitedMs}ms 内）`
        : `画面 ${CHANGE_TIMEOUT_MS}ms 内无变化：可能没点中、控件无响应或变化不在截屏范围内。不要重复点同一位置，先确认元素位置或换键盘/其他方法`
    }
  }
  const streamSettle = options.observe && options.streamToken !== undefined
  const waitAfterMs = options.waitAfterMs ?? (streamSettle ? settleMs : options.fallbackWaitMs)
  if (waitAfterMs > 0) await waitMs(waitAfterMs, ctx.signal)
  const receipt = windowReceipt(options.windowBefore)
  const text = [options.actionText, changeText, receipt].filter(Boolean).join('；')
  if (!options.observe) return `${text}；旧截图已失效，继续操作前请重新截图`
  return observeShot(ctx, text, options.display)
}

/** 返回操作后的可点击截图；前台已切走或截图失败时退化为纯文本。 */
async function observeShot(ctx: ToolContext, text: string, display: number): Promise<unknown> {
  const s = state(ctx)
  if (!s.target || foregroundHandle() !== s.target) return `${text}；前台窗口已变化，未自动截图。请先 focus_window 再观察`
  if (s.screenshots >= SCREENSHOT_BUDGET) return `${text}；本次任务截图已达上限 ${SCREENSHOT_BUDGET} 张，不再自动截图`
  try {
    const shot = await captureForState(ctx, { display, maxWidth: OBSERVE_MAX_WIDTH })
    return { text: `${text}\n${shot.output.text}`, image: shot.output.image }
  } catch (error) {
    return `${text}；自动截图失败：${error instanceof Error ? error.message : String(error)}`
  }
}

/** 截图并记账：单任务预算、序号自增、元信息入表都由这里统一处理；优先取视频流当前帧。 */
async function captureForState(ctx: ToolContext, options: {
  display?: number
  region?: CaptureRegion
  viewOnly?: boolean
  windowRect?: CaptureRegion | null
  maxWidth?: number
}): Promise<{ output: ImageToolOutput; meta: CaptureMeta }> {
  const s = state(ctx)
  const target = s.target
  if (!target) throw new Error('目标窗口未聚焦，请先调用 focus_window')
  s.screenshots++
  if (s.screenshots > SCREENSHOT_BUDGET) {
    throw new Error(`本次任务截图已达上限 ${SCREENSHOT_BUDGET} 张，继续截图只会空耗步数。请停止操作，报告已完成的部分与卡住的地方`)
  }
  const display = options.display ?? displayForHwnd(target)
  const windowRect = options.windowRect === undefined ? windowRectFor(target) : options.windowRect ?? undefined
  const id = s.nextId++
  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH
  const streamed = await grabCaptureStream({
    displayId: display,
    region: options.region,
    windowRect,
    viewOnly: options.viewOnly === true,
    maxWidth,
    dataDir: ctx.sessionDir ?? '',
    id,
    actionSeq: s.actionSeq,
  })
  const result = streamed ?? await capture({
    display,
    region: options.region,
    viewOnly: options.viewOnly,
    windowRect,
    maxWidth,
    dataDir: ctx.sessionDir ?? '',
    id,
    actionSeq: s.actionSeq,
  })
  s.captures.set(result.meta.id, result.meta)
  return result
}

/** 同一物理坐标连续点击熔断：第 SAME_POINT_LIMIT+1 次直接拒绝，不落到桌面上。 */
function guardRepeatClick(ctx: ToolContext, at: { x: number; y: number }): void {
  const s = state(ctx)
  const key = `${at.x},${at.y}`
  if (s.lastClick?.key === key && s.lastClick.count >= SAME_POINT_LIMIT) {
    throw new Error(`同一位置 (${key}) 已连续点击 ${s.lastClick.count} 次仍未生效。不要再点这里：先确认目标元素位置或改用键盘/其他方法，必要时报告卡住`)
  }
}
function recordClick(ctx: ToolContext, at: { x: number; y: number }): void {
  const s = state(ctx)
  const key = `${at.x},${at.y}`
  s.lastClick = s.lastClick?.key === key ? { key, count: s.lastClick.count + 1 } : { key, count: 1 }
}
/** 键盘与滚动会改变界面状态，重置「同点连击」计数。 */
function resetRepeatClick(ctx: ToolContext): void { state(ctx).lastClick = undefined }

/** 统一包装：租约在队列外，实际桌面动作走全局串行队列。 */
function desktopTool(name: string, description: string, parameters: Record<string, unknown>, work: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>): ToolDefinition {
  return {
    name, description, parameters, exclusiveGroup: DESKTOP_EXCLUSIVE_GROUP, lazy: true, summary: description,
    execute: async (args, ctx) => { acquireLease(ctx); return desktopQueue(ctx.signal, () => work(args, ctx)) },
  }
}

/**
 * 桌面工具定义。
 * 每个工具都声明 `exclusiveGroup: 'desktop'`（整批串行）；主 Agent 经 `load_tools` 加载 `desktop` 组后可用。
 */
export const desktopTools: ToolDefinition[] = [
  desktopTool('list_windows', '列出可见顶层窗口（最多 20 个）与显示器清单；窗口的 display 是所在显示器 id，可直传 screenshot。', object({}), async () => {
    const windows = listWindows()
    return { displays: listDisplays(), windows: windows.map(item => ({ ...item, display: displayForRect(item.rect) })) }
  }),

  desktopTool('focus_window', '按标题或窗口句柄聚焦目标窗口；截图与所有键鼠操作前必须先调用它，之后操作与截图都以这个窗口为准。', object({ title: { type: 'string' }, hwnd: { type: 'string' } }), async (args, ctx) => {
    const result = focusWindow(typeof args.title === 'string' ? args.title : undefined, typeof args.hwnd === 'string' ? args.hwnd : undefined)
    const s = state(ctx)
    s.target = result.hwnd
    s.actionSeq++
    s.captures.clear()
    s.lastClick = undefined
    // 聚焦时预热目标显示器所在视频流（失败会自动回退静态采集，不影响聚焦结果）
    await ensureCaptureStream(displayForRect(result.rect))
    return result
  }),

  desktopTool('screenshot', '截取目标窗口（默认）或指定显示器，返回可点击的画面；必须先 focus_window 聚焦目标窗口。region 只用于放大查看指定区域，返回的图不能用于点击。', object({
    display: { type: 'number', description: '目标显示器 id（见 list_windows 的 displays）；缺省截目标窗口所在显示器' },
    region: object({ x: { type: 'number', description: '相对显示器左上角' }, y: { type: 'number', description: '相对显示器左上角' }, width: { type: 'number' }, height: { type: 'number' } }, ['x', 'y', 'width', 'height']),
    full: { type: 'boolean', description: 'true 时截整块显示器而不是目标窗口' },
    maxWidth: { type: 'number', minimum: 320, maximum: 3840 },
    delayMs: { type: 'number', minimum: 0, maximum: 3000 },
  }), async (args, ctx) => {
    const target = requireTarget(ctx)
    const s = state(ctx)
    const display = args.display === undefined ? displayForHwnd(target) : number(args.display, 'display', 1, Number.MAX_SAFE_INTEGER)
    const bounds = displayBounds(display)
    if (!bounds) throw new Error('找不到显示器')
    // 视频流本身就是实时帧，默认不再等待渲染；静态回退仍保留 250ms 渲染等待
    const streamReady = await ensureCaptureStream(display)
    await waitMs(number(args.delayMs, 'delayMs', 0, 3000, streamReady ? 0 : 250), ctx.signal)
    let region: CaptureRegion | undefined
    if (args.region && typeof args.region === 'object') {
      const raw = args.region as Record<string, unknown>
      const rx = number(raw.x, 'region.x', -100000, 100000)
      const ry = number(raw.y, 'region.y', -100000, 100000)
      const width = number(raw.width, 'region.width', 1, 100000)
      const height = number(raw.height, 'region.height', 1, 100000)
      if (rx < 0 || ry < 0 || rx + width > bounds.width || ry + height > bounds.height) {
        throw new Error(`region 是显示器内相对坐标（0,0 为显示器左上角），有效范围 x 0..${bounds.width - 1}、y 0..${bounds.height - 1}，收到 x=${rx},y=${ry},w=${width},h=${height}`)
      }
      region = { x: bounds.x + rx, y: bounds.y + ry, width, height }
    }
    const shot = await captureForState(ctx, {
      display, region, viewOnly: region !== undefined,
      windowRect: region ? null : args.full === true ? null : undefined,
      maxWidth: number(args.maxWidth, 'maxWidth', 320, 3840, DEFAULT_MAX_WIDTH),
    })
    if (shot.meta.foreground !== s.target) throw new Error('截图期间目标窗口失焦，请重新聚焦')
    return shot.output
  }),

  desktopTool('keyboard_type', '向已聚焦的目标窗口输入 Unicode 文本；执行后自动返回新截图。', object({
    text: { type: 'string' }, enterAfter: { type: 'boolean' }, waitAfterMs: wait, observe: observeParam,
  }, ['text']), async (args, ctx) => {
    requireTarget(ctx)
    if (typeof args.text !== 'string' || args.text.length > 10000) throw new Error('text 必须为不超过 10000 字符的字符串')
    const context = actionContext(ctx)
    resetRepeatClick(ctx)
    const observe = args.observe !== false
    const change = observe ? await armChange(context.display) : {}
    typeText(args.text, ctx.signal)
    if (args.enterAfter === true) pressKeys(['enter'], ctx.signal)
    action(ctx)
    return afterAction(ctx, {
      actionText: `已输入 ${args.text.length} 个字符${args.enterAfter === true ? '并按回车' : ''}`,
      observe, ...change, display: context.display, windowBefore: context.snapshot,
      waitAfterMs: optionalWaitAfter(args), fallbackWaitMs: 200,
    })
  }),

  desktopTool('key_press', '按下组合键；依次按下，反序释放。执行后自动返回新截图。', object({
    keys: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4 }, waitAfterMs: wait, observe: observeParam,
  }, ['keys']), async (args, ctx) => {
    requireTarget(ctx)
    if (!Array.isArray(args.keys) || args.keys.length < 1 || args.keys.length > 4 || !args.keys.every(item => typeof item === 'string')) throw new Error('keys 必须是 1 到 4 个键名')
    const context = actionContext(ctx)
    resetRepeatClick(ctx)
    const observe = args.observe !== false
    const change = observe ? await armChange(context.display) : {}
    pressKeys(args.keys as string[], ctx.signal)
    action(ctx)
    return afterAction(ctx, {
      actionText: `已按下 ${args.keys.join('+')}`,
      observe, ...change, display: context.display, windowBefore: context.snapshot,
      waitAfterMs: optionalWaitAfter(args), fallbackWaitMs: 200,
    })
  }),

  desktopTool('mouse_click', '按截图视觉图坐标点击目标窗口；执行后自动返回操作结果与新截图。', object({
    screenshotId: screenshotIdParam, x: coord, y: coord, button: { type: 'string', enum: ['left', 'right', 'middle'] }, clicks: { type: 'number', enum: [1, 2] }, waitAfterMs: wait, observe: observeParam,
  }, ['screenshotId', 'x', 'y']), async (args, ctx) => {
    const { at, note } = point(args, 'x', 'y', ctx)
    const button = args.button === undefined ? 'left' : args.button
    if (button !== 'left' && button !== 'right' && button !== 'middle') throw new Error('不支持的鼠标按钮')
    const clicks = number(args.clicks, 'clicks', 1, 2, 1)
    if (!Number.isInteger(clicks)) throw new Error('clicks 只能是 1 或 2')
    guardRepeatClick(ctx, at)
    const context = actionContext(ctx)
    moveTo(at)
    // 先落点再静止片刻取基线：否则悬停效果会在点击前生效，被误判成「点击有变化」
    await waitMs(80, ctx.signal)
    const observe = args.observe !== false
    const change = observe ? await armChange(context.display, at) : {}
    click(button, clicks, ctx.signal)
    action(ctx)
    recordClick(ctx, at)
    return afterAction(ctx, {
      actionText: context.snapshot.title ? `已在屏幕坐标 ${at.x},${at.y} 点击（目标窗口「${context.snapshot.title}」）${note ? '；' + note : ''}` : `已在屏幕坐标 ${at.x},${at.y} 点击${note ? '；' + note : ''}`,
      observe, ...change, display: context.display, windowBefore: context.snapshot, point: at,
      waitAfterMs: optionalWaitAfter(args), fallbackWaitMs: 300,
    })
  }),

  desktopTool('mouse_move', '按截图视觉图坐标移动鼠标（常用于悬停展开菜单）。', object({ screenshotId: screenshotIdParam, x: coord, y: coord, waitAfterMs: wait }), async (args, ctx) => {
    const { at } = point(args, 'x', 'y', ctx)
    moveTo(at)
    action(ctx)
    await after(args, ctx, 100)
    return `已移动至屏幕坐标 ${at.x},${at.y}；旧截图已失效，下一步操作前请重新截图`
  }),

  desktopTool('mouse_drag', '在同一张截图上指定起点和终点拖动；执行后自动返回新截图。', object({
    screenshotId: screenshotIdParam, fromX: coord, fromY: coord, toX: coord, toY: coord, waitAfterMs: wait, observe: observeParam,
  }, ['screenshotId', 'fromX', 'fromY', 'toX', 'toY']), async (args, ctx) => {
    const from = point(args, 'fromX', 'fromY', ctx)
    const to = point(args, 'toX', 'toY', ctx)
    const context = actionContext(ctx)
    resetRepeatClick(ctx)
    const observe = args.observe !== false
    const change = observe ? await armChange(context.display) : {}
    await drag(from.at, to.at, ctx.signal)
    action(ctx)
    return afterAction(ctx, {
      actionText: `已从 ${from.at.x},${from.at.y} 拖到 ${to.at.x},${to.at.y}${from.note ? '；' + from.note : ''}`,
      observe, ...change, display: context.display, windowBefore: context.snapshot,
      waitAfterMs: optionalWaitAfter(args), fallbackWaitMs: 300,
    })
  }),

  desktopTool('mouse_scroll', '在截图指定位置滚动；正数向上，负数向下；执行后自动返回新截图。', object({
    screenshotId: screenshotIdParam, x: coord, y: coord, amount: { type: 'number', minimum: -20, maximum: 20 }, waitAfterMs: wait, observe: observeParam,
  }, ['screenshotId', 'x', 'y', 'amount']), async (args, ctx) => {
    const { at, note } = point(args, 'x', 'y', ctx)
    const context = actionContext(ctx)
    resetRepeatClick(ctx)
    moveTo(at)
    await waitMs(80, ctx.signal)
    const observe = args.observe !== false
    const change = observe ? await armChange(context.display, at) : {}
    scroll(number(args.amount, 'amount', -20, 20))
    action(ctx)
    return afterAction(ctx, {
      actionText: `已滚动 ${number(args.amount, 'amount', -20, 20)} 格${note ? '；' + note : ''}`,
      observe, ...change, display: context.display, windowBefore: context.snapshot, point: at,
      waitAfterMs: optionalWaitAfter(args), fallbackWaitMs: 200,
    })
  }),

  desktopTool('wait', '可取消的等待，最长 5 秒。', object({ ms: { type: 'number', minimum: 0, maximum: 5000 } }, ['ms']), async (args, ctx) => {
    await waitMs(number(args.ms, 'ms', 0, 5000), ctx.signal)
    return '等待完成'
  }),
]

export const DESKTOP_TOOL_NAMES: readonly string[] = desktopTools.map(tool => tool.name)

export function registerDesktopTools(registry: ToolRegistry): void {
  registry.registerGroup(DESKTOP_EXCLUSIVE_GROUP, '操作 Windows 桌面：列出/聚焦窗口、截图、鼠标键盘与滚动；先 focus_window 再 screenshot', desktopTools)
}
