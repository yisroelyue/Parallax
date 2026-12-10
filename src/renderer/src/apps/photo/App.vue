<script setup lang="ts">
/*
 * photo 主页面：顶栏（文件信息 + 撤销/重做/重置）+ 画布（预览渲染与涂抹/剪裁交互）
 * + 底部工具坞（功能菜单：剪裁旋转 / 马赛克 / 调节 ‖ 剪裁确认（取消/应用剪裁）· 保存）
 * + 右侧效果面板；落盘统一走「保存图像」弹窗（默认写回原图，可切导出副本）。
 * 编辑状态走 editor.ts 管线渲染；交互坐标一律归一化，与显示缩放解耦。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ToastViewport from '../../components/ToastViewport.vue'
import { showToast } from '../../services/toast'
import CropOverlay from './CropOverlay.vue'
import { canvasToBmpBlob, canvasToIcoBlob } from './encoders'
import {
  closeWindow,
  minimizeWindow,
  openFile,
  readFile,
  toggleMaximizeWindow,
  writeFile,
} from './api'
import {
  cloneState,
  createInitialState,
  EditHistory,
  finishPipeline,
  renderBase,
  renderPipeline,
  transformSize,
  type AdjustKey,
  type PhotoCrop,
  type PhotoEditState,
  type PhotoMosaic,
} from './editor'
import { registerPhotoTestApi, type PhotoRenderStats } from './testing'

const props = defineProps<{ filePath: string | null }>()

/* —— 图标（Tabler 轮廓风格，stroke 1.8，与设计图同款）—— */
const icons = {
  open: '<path d="M3 7a2 2 0 0 1 2 -2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2z"/><path d="M3 12h18"/>',
  undo: '<path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-3"/>',
  redo: '<path d="M15 14l4 -4l-4 -4"/><path d="M19 10h-11a4 4 0 1 0 0 8h3"/>',
  reset: '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>',
  rotL: '<path d="M3 12a9 9 0 1 0 9 -9c-2.52 0 -4.93 1 -6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  rotR: '<path d="M21 12a9 9 0 1 1 -9 -9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  flipH: '<path d="M12 4v16" stroke-dasharray="2 3"/><path d="M8 7l-4 5l4 5"/><path d="M16 7l4 5l-4 5"/>',
  flipV: '<path d="M4 12h16" stroke-dasharray="2 3"/><path d="M7 8l5 -4l5 4"/><path d="M7 16l5 4l5 -4"/>',
  crop: '<path d="M8 5v10a1 1 0 0 0 1 1h10"/><path d="M5 8h10a1 1 0 0 1 1 1v10"/>',
  mosaic: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  sliders: '<path d="M21 4h-7"/><path d="M10 4H3"/><path d="M21 12h-9"/><path d="M8 12H3"/><path d="M21 20h-5"/><path d="M12 20H3"/><circle cx="12" cy="4" r="2"/><circle cx="6" cy="12" r="2"/><circle cx="14" cy="20" r="2"/>',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2z"/><path d="M17 21v-7a1 1 0 0 0 -1 -1H8a1 1 0 0 0 -1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  download: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4v12"/>',
  x: '<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  chevron: '<path d="M6 9l6 6l6 -6"/>',
  winMin: '<path d="M5 12l14 0"/>',
  winMax: '<path d="M4 8v-2a2 2 0 0 1 2 -2h2"/><path d="M4 16v2a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M16 20h2a2 2 0 0 0 2 -2v-2"/>',
  winClose: '<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>',
}

/* —— 文件加载 —— */
const img = ref<HTMLImageElement | null>(null)
const fileName = ref('')
const byteSize = ref(0)
const loading = ref(true)
const loadError = ref('')

/* —— 编辑状态与历史 —— */
const history = new EditHistory()
const state = ref<PhotoEditState>(createInitialState())
const canUndo = ref(false)
const canRedo = ref(false)
/** 已保存快照（结构比较判 dirty） */
let savedSnapshot = JSON.stringify(createInitialState())

/** 马赛克进行中笔迹（渲染时临时并入，pointerup 才入历史） */
const drawing = ref<PhotoMosaic | null>(null)
/**
 * 实际参与渲染的状态：含进行中笔迹；剪裁模式显示变换后满幅图
 * （框选需要看到全图），马赛克点映射到满幅坐标预览。
 */
const renderState = computed<PhotoEditState>(() => {
  let s = state.value
  if (drawing.value) s = { ...s, mosaics: [...s.mosaics, drawing.value] }
  if (mode.value === 'crop') {
    s = {
      ...s,
      crop: { x: 0, y: 0, w: 1, h: 1 },
      mosaics: s.mosaics.map((stroke) => mosaicToFull(stroke, state.value.crop)),
    }
  }
  return s
})

const dirty = computed(() => JSON.stringify(state.value) !== savedSnapshot)

/** 编辑摘要（状态徽标文案） */
const editSummary = computed(() => {
  const s = state.value
  const parts: string[] = []
  if (s.transform.quarter) parts.push(`旋转 ${s.transform.quarter * 90}°`)
  if (s.transform.flipH) parts.push('水平翻转')
  if (s.transform.flipV) parts.push('垂直翻转')
  if (s.crop.w < 0.999 || s.crop.h < 0.999) parts.push('已剪裁')
  if (s.mosaics.length) parts.push(`马赛克 ${s.mosaics.length} 处`)
  if (s.adjust.brightness) parts.push(`亮度 ${fmtSigned(s.adjust.brightness)}`)
  if (s.adjust.contrast) parts.push(`对比度 ${fmtSigned(s.adjust.contrast)}`)
  if (s.adjust.saturation) parts.push(`饱和度 ${fmtSigned(s.adjust.saturation)}`)
  if (s.adjust.temperature) parts.push(`色温 ${fmtSigned(s.adjust.temperature)}`)
  if (s.adjust.blur) parts.push(`模糊 ${s.adjust.blur}px`)
  return parts.join(' · ')
})

/* —— 尺寸 —— */
/** 变换后（未裁）满幅尺寸 */
const fullSize = computed(() =>
  img.value
    ? transformSize(img.value.naturalWidth, img.value.naturalHeight, state.value.transform.quarter)
    : { width: 0, height: 0 },
)
/** 当前输出（裁后）尺寸 */
const outSize = computed(() => ({
  width: Math.max(1, Math.round(fullSize.value.width * state.value.crop.w)),
  height: Math.max(1, Math.round(fullSize.value.height * state.value.crop.h)),
}))
/** 画布视图尺寸：剪裁模式显示变换后满幅（框选需要），平时为裁后输出尺寸。 */
const viewSize = computed(() => (mode.value === 'crop' ? fullSize.value : outSize.value))

/* —— 模式 / 菜单 / 面板 —— */
const mode = ref<'none' | 'crop' | 'mosaic'>('none')
const menuOpen = ref<'' | 'transform' | 'mosaic'>('')
const cropRatio = ref<number | null>(null)
const cropDraft = ref<PhotoCrop | null>(null)
const mosaicCell = ref(16)
const panelOpen = ref(false)

/** 剪裁比例预设（与设计图菜单一致） */
const RATIOS: { key: string; label: string; ratio: number | null }[] = [
  { key: 'free', label: '自由比例', ratio: null },
  { key: '1:1', label: '1:1', ratio: 1 },
  { key: '4:3', label: '4:3', ratio: 4 / 3 },
  { key: '16:9', label: '16:9', ratio: 16 / 9 },
]
const activeRatioKey = computed(
  () => RATIOS.find((r) => r.ratio === cropRatio.value)?.key ?? null,
)
/** 剪裁比例换算到归一化空间后传给 CropOverlay（锁定比例的拖拽缩放按此计算）。 */
const cropRatioNorm = computed(() =>
  cropRatio.value == null ? null : pixelRatioToNorm(cropRatio.value),
)

/* —— 视图（缩放与显示尺寸）—— */
const viewportRef = ref<HTMLElement | null>(null)
const shotRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const dockRef = ref<HTMLElement | null>(null)
/** zoom 相对「适应窗口」的倍数 */
const zoom = ref(1)
let fitScale = 1
/** CSS 显示尺寸（CropOverlay / 坐标换算用） */
const dispW = ref(0)
const dispH = ref(0)
const zoomLabel = ref('100%')

/** 基础层缓存：transform + crop 不变时复用（涂抹 / 滑杆实时预览的关键） */
let baseCache: { key: string; canvas: HTMLCanvasElement } | null = null

function baseKey(s: PhotoEditState): string {
  const t = s.transform
  const c = s.crop
  return `${t.quarter}|${t.flipH}|${t.flipV}|${c.x.toFixed(6)}|${c.y.toFixed(6)}|${c.w.toFixed(6)}|${c.h.toFixed(6)}`
}

function baseCanvasOf(s: PhotoEditState): HTMLCanvasElement {
  const key = baseKey(s)
  if (baseCache?.key === key) return baseCache.canvas
  const canvas = renderBase(img.value!, s.transform, s.crop)
  baseCache = { key, canvas }
  return canvas
}

/** 重绘预览：fit × zoom 为 CSS 比例，再乘 dpr 出渲染分辨率。 */
function redraw(): void {
  const image = img.value
  const canvas = canvasRef.value
  const viewport = viewportRef.value
  if (!image || !canvas || !viewport) return
  const fit = Math.min(
    1,
    (viewport.clientWidth - 56) / viewSize.value.width,
    (viewport.clientHeight - 56) / viewSize.value.height,
  )
  fitScale = fit
  const display = fit * zoom.value
  const dpr = window.devicePixelRatio || 1
  const out = finishPipeline(
    baseCanvasOf(renderState.value),
    renderState.value.mosaics,
    renderState.value.adjust,
    display * dpr,
  )
  canvas.width = out.width
  canvas.height = out.height
  canvas.getContext('2d')!.drawImage(out, 0, 0)
  dispW.value = Math.max(1, Math.round(viewSize.value.width * display))
  dispH.value = Math.max(1, Math.round(viewSize.value.height * display))
  zoomLabel.value = `${Math.round(display * 100)}%`
}

/* —— 历史提交 —— */
function commit(next: PhotoEditState): void {
  state.value = next
  history.push(next)
  canUndo.value = history.canUndo
  canRedo.value = history.canRedo
  redraw()
}

function restoreHistory(): void {
  canUndo.value = history.canUndo
  canRedo.value = history.canRedo
  redraw()
}

function undo(): void {
  const prev = history.undo()
  if (!prev) return
  state.value = prev
  exitModes()
  restoreHistory()
}

function redo(): void {
  const next = history.redo()
  if (!next) return
  state.value = next
  exitModes()
  restoreHistory()
}

/** 全部重置：回到初始状态（仍可撤销）。 */
function resetAll(): void {
  exitModes()
  commit(createInitialState())
}

function exitModes(): void {
  const wasCrop = mode.value === 'crop'
  mode.value = 'none'
  cropDraft.value = null
  drawing.value = null
  menuOpen.value = ''
  // 剪裁模式画布显示满幅，退出时视图切回裁后输出，需要重绘
  if (wasCrop) redraw()
}

/* —— 变换（旋转 / 翻转，crop 与马赛克坐标联动换算）—— */
type Point = { x: number; y: number }

/** 对 crop 矩形与马赛克点统一施加映射后取 bbox。 */
function mapState(s: PhotoEditState, mapPoint: (p: Point) => Point): PhotoEditState {
  const c = s.crop
  const corners: Point[] = [
    { x: c.x, y: c.y },
    { x: c.x + c.w, y: c.y },
    { x: c.x, y: c.y + c.h },
    { x: c.x + c.w, y: c.y + c.h },
  ].map(mapPoint)
  const xs = corners.map((p) => p.x)
  const ys = corners.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return {
    ...s,
    crop: {
      x,
      y,
      w: Math.max(...xs) - x,
      h: Math.max(...ys) - y,
    },
    mosaics: s.mosaics.map((stroke) => ({
      cell: stroke.cell,
      points: stroke.points.map(mapPoint),
    })),
  }
}

/** 右转（dir=1）/ 左转（dir=3）90°：归一化坐标随象限旋转。 */
function rotate(dir: 1 | 3): void {
  if (!img.value) return
  const s = state.value
  const quarter = ((s.transform.quarter + dir) % 4) as 0 | 1 | 2 | 3
  const mapPoint =
    dir === 1 ? (p: Point) => ({ x: 1 - p.y, y: p.x }) : (p: Point) => ({ x: p.y, y: 1 - p.x })
  exitModes()
  commit(mapState({ ...s, transform: { ...s.transform, quarter } }, mapPoint))
}

function flip(axis: 'h' | 'v'): void {
  if (!img.value) return
  const s = state.value
  const transform =
    axis === 'h'
      ? { ...s.transform, flipH: !s.transform.flipH }
      : { ...s.transform, flipV: !s.transform.flipV }
  const mapPoint =
    axis === 'h' ? (p: Point) => ({ x: 1 - p.x, y: p.y }) : (p: Point) => ({ x: p.x, y: 1 - p.y })
  exitModes()
  commit(mapState({ ...s, transform }, mapPoint))
}

/* —— 剪裁 —— */
/** 马赛克点：当前裁剪空间 → 满幅空间（剪裁模式满幅预览用）。 */
function mosaicToFull(stroke: PhotoMosaic, crop: PhotoCrop): PhotoMosaic {
  return {
    cell: stroke.cell,
    points: stroke.points.map((p) => ({
      x: crop.x + p.x * crop.w,
      y: crop.y + p.y * crop.h,
    })),
  }
}

/** 马赛克点：旧裁剪空间 → 新裁剪空间（应用剪裁时跟随换算，出界点渲染自然裁掉）。 */
function remapMosaic(stroke: PhotoMosaic, from: PhotoCrop, to: PhotoCrop): PhotoMosaic {
  return {
    cell: stroke.cell,
    points: stroke.points.map((p) => ({
      x: (from.x + p.x * from.w - to.x) / to.w,
      y: (from.y + p.y * from.h - to.y) / to.h,
    })),
  }
}

/**
 * 像素比例 → 归一化空间比例（w/h）：draft 是满幅归一化矩形，
 * 像素宽高比 R = (w·W)/(h·H)，故 w/h = R·H/W。
 */
function pixelRatioToNorm(ratio: number): number {
  const full = fullSize.value
  return full.width ? (ratio * full.height) / full.width : ratio
}

function selectRatio(key: string): void {
  const preset = RATIOS.find((r) => r.key === key)
  if (!preset || !img.value) return
  const ratio = preset.ratio
  const cur = cropDraft.value ? { ...cropDraft.value } : { ...state.value.crop }
  // 剪裁中重选同比例、或自由比例：保持现框；锁定比例初进：取满幅内最大居中框
  // 同比例判定按「像素宽高比」比较（归一化 w/h 会随图片形状失真）
  if (ratio != null) {
    const full = fullSize.value
    const curPixel = (cur.w * full.width) / (cur.h * full.height)
    if (Math.abs(curPixel - ratio) >= 0.005) {
      const nr = pixelRatioToNorm(ratio)
      // 满幅内最大框：nr ≥ 1 宽受限（w=1, h=1/nr）；nr < 1 高受限（h=1, w=nr）
      const w = nr >= 1 ? 1 : nr
      const h = nr >= 1 ? 1 / nr : 1
      cur.x = (1 - w) / 2
      cur.y = (1 - h) / 2
      cur.w = w
      cur.h = h
    }
  }
  cropRatio.value = ratio
  cropDraft.value = cur
  mode.value = 'crop'
  menuOpen.value = ''
  redraw() // 进入剪裁模式：画布切显满幅
}

function onDraftUpdate(crop: PhotoCrop): void {
  cropDraft.value = crop
}

/** 应用剪裁：draft 入历史，马赛克点随裁剪空间换算。 */
function applyCrop(): void {
  const draft = cropDraft.value
  if (!draft) return
  const prev = state.value.crop
  // 先退出剪裁模式（视图切回裁后输出），再提交触发重绘
  mode.value = 'none'
  cropDraft.value = null
  commit({
    ...state.value,
    crop: { ...draft },
    mosaics: state.value.mosaics.map((stroke) => remapMosaic(stroke, prev, draft)),
  })
}

function cancelCrop(): void {
  mode.value = 'none'
  cropDraft.value = null
  redraw()
}

/* —— 马赛克 —— */
function startMosaic(cell: number): void {
  mosaicCell.value = cell
  mode.value = 'mosaic'
  menuOpen.value = ''
}

function clearMosaics(): void {
  exitModes()
  commit({ ...state.value, mosaics: [] })
}

/** 画布指针 → 相对显示区归一化坐标。 */
function canvasPoint(e: PointerEvent): Point | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  const x = (e.clientX - rect.left) / rect.width
  const y = (e.clientY - rect.top) / rect.height
  if (x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x, y }
}

function onCanvasDown(e: PointerEvent): void {
  if (mode.value !== 'mosaic' || !img.value) return
  const p = canvasPoint(e)
  if (!p) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drawing.value = { points: [p], cell: mosaicCell.value }
  redraw()
}

function onCanvasMove(e: PointerEvent): void {
  if (!drawing.value) return
  const p = canvasPoint(e)
  if (!p) return
  const last = drawing.value.points[drawing.value.points.length - 1]
  // 距离阈值：显示 2px，避免点列过密
  if (Math.hypot((p.x - last.x) * dispW.value, (p.y - last.y) * dispH.value) < 2) return
  drawing.value.points.push(p)
  redraw()
}

function onCanvasUp(): void {
  const stroke = drawing.value
  drawing.value = null
  if (!stroke || !stroke.points.length) {
    redraw()
    return
  }
  commit({ ...state.value, mosaics: [...state.value.mosaics, stroke] })
}

/* —— 效果调节 —— */
/** 滑杆数值显示：正数带 + 号。 */
function fmtSigned(v: number): string {
  return v > 0 ? `+${v}` : `${v}`
}

function onAdjustInput(key: AdjustKey, value: number): void {
  state.value = { ...state.value, adjust: { ...state.value.adjust, [key]: value } }
  redraw()
}

/** 滑杆松手才入历史（一次拖动 = 一步）。 */
function onAdjustChange(): void {
  history.push(state.value)
  canUndo.value = history.canUndo
  canRedo.value = history.canRedo
}

function resetAdjust(): void {
  commit({
    ...state.value,
    adjust: { brightness: 0, contrast: 0, saturation: 0, temperature: 0, blur: 0 },
  })
}

/* —— 缩放 —— */
function zoomBy(factor: number): void {
  zoom.value = Math.min(8, Math.max(0.25, zoom.value * factor))
  redraw()
}

/**
 * Ctrl+滚轮缩放（纯滚轮留给画布滚动），以鼠标位置为锚点：
 * 保持鼠标指向的图像内容点在视口中不动，溢出后自动出滚动条。
 */
async function onWheel(e: WheelEvent): Promise<void> {
  if (!e.ctrlKey) return
  e.preventDefault()
  const shot = shotRef.value
  const viewport = viewportRef.value
  if (!shot || !viewport || !img.value) return
  // 鼠标指向的内容点（相对当前图片显示框）
  const shotRect = shot.getBoundingClientRect()
  const mx = e.clientX - shotRect.left
  const my = e.clientY - shotRect.top
  const oldZoom = zoom.value
  zoomBy(e.deltaY < 0 ? 1.25 : 1 / 1.25)
  const k = zoom.value / oldZoom
  if (k === 1) return
  // 目标：缩放后内容点新坐标 (mx*k, my*k) 仍落在视口内鼠标位置上
  const vpRect = viewport.getBoundingClientRect()
  const targetLeft = e.clientX - vpRect.left - mx * k
  const targetTop = e.clientY - vpRect.top - my * k
  await nextTick() // 等 .ph-shot 尺寸 patch 完成再算滚动偏移
  const next = shot.getBoundingClientRect()
  viewport.scrollLeft += next.left - targetLeft
  viewport.scrollTop += next.top - targetTop
}

/** 实际大小（100% 像素）。 */
function zoomActual(): void {
  if (fitScale > 0) zoom.value = Math.min(8, Math.max(0.25, 1 / fitScale))
  redraw()
}

/** 适应窗口。 */
function zoomFit(): void {
  zoom.value = 1
  redraw()
}

/* —— 编码与落盘 —— */
function toBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片编码失败'))),
      mime,
      quality,
    )
  })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return dataUrl.slice(dataUrl.indexOf(',') + 1)
}

function humanSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 原格式写回映射（bmp / gif 不可编码，保存时提示走导出）。 */
const SAVE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

const busy = ref(false)

/** 保存：当前编辑全分辨率渲染，按原格式写回原文件（Ctrl+S 与弹窗保存模式共用）。 */
async function doSave(): Promise<void> {
  if (!img.value || !props.filePath || busy.value) return
  const ext = fileExt()
  const mime = SAVE_MIME[ext]
  if (!mime) {
    showToast(`${ext} 格式不支持直接写回，请在保存弹窗中改用「导出副本」`, 'error')
    return
  }
  busy.value = true
  try {
    const canvas = finishPipeline(baseCanvasOf(state.value), state.value.mosaics, state.value.adjust, 1)
    const blob = await encodeCurrent(canvas, 'save')
    const result = await writeFile(props.filePath, await blobToBase64(blob))
    if (result.ok) {
      savedSnapshot = JSON.stringify(state.value)
      saveOpen.value = false
      showToast(`已保存：${result.path}`)
    } else {
      showToast(`保存失败：${result.error}`, 'error')
    }
  } catch (error) {
    showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  } finally {
    busy.value = false
  }
}

/* —— 保存 / 导出弹窗（统一落盘入口：默认写回原文件，可切导出副本）—— */
const saveOpen = ref(false)
/** 保存方式：save = 写回原文件（保持原格式）；export = 另存「原名-编辑.<fmt>」副本 */
const saveMode = ref<'save' | 'export'>('save')
const exportFormat = ref<'png' | 'jpg' | 'webp' | 'bmp' | 'ico'>('jpg')
const exportQuality = ref(85)
const exportScalePct = ref(100)
const exportEstimate = ref<string>('—')
/** quality：是否显示质量滑杆；scaled：是否参与尺寸档位（ICO 固定缩至 256 内）。 */
interface ExportFormatMeta {
  fmt: 'png' | 'jpg' | 'webp' | 'bmp' | 'ico'
  mime: string
  ext: string
  desc: string
  quality: boolean
  scaled: boolean
}
const EXPORT_FORMATS: ExportFormatMeta[] = [
  { fmt: 'png', mime: 'image/png', ext: 'png', desc: 'PNG · 无损压缩，保留透明', quality: false, scaled: true },
  { fmt: 'jpg', mime: 'image/jpeg', ext: 'jpg', desc: 'JPG · 有损压缩，兼容性最好', quality: true, scaled: true },
  { fmt: 'webp', mime: 'image/webp', ext: 'webp', desc: 'WEBP · 高压缩，现代格式', quality: true, scaled: true },
  { fmt: 'bmp', mime: 'image/bmp', ext: 'bmp', desc: 'BMP · 无损位图，体积大，不透明', quality: false, scaled: true },
  { fmt: 'ico', mime: 'image/x-icon', ext: 'ico', desc: 'ICO · Windows 图标，超边自动等比缩至 256 内', quality: false, scaled: false },
]
const exportMeta = computed(() => EXPORT_FORMATS.find((f) => f.fmt === exportFormat.value)!)

/** 当前文件后缀（小写带点；无文件为空串）。 */
function fileExt(): string {
  return props.filePath ? props.filePath.slice(props.filePath.lastIndexOf('.')).toLowerCase() : ''
}

/** 原格式是否支持写回（bmp/gif 不可编码，只能走导出副本）。 */
function canSaveBack(): boolean {
  return SAVE_MIME[fileExt()] !== undefined
}

/** 保存模式的写回 MIME（不可写回为 undefined）。 */
const saveBackMime = computed(() => SAVE_MIME[fileExt()])
/** 保存模式下是否有质量滑杆（jpeg/webp 有损；png 无损不显示）。 */
const saveBackLossy = computed(() =>
  saveBackMime.value === 'image/jpeg' || saveBackMime.value === 'image/webp',
)

/** 弹窗缩略图：当前效果全尺寸渲染后 contain 画进小画布。 */
const exportPreviewRef = ref<HTMLCanvasElement | null>(null)

/** 导出渲染比例：档位缩放（ICO 由编码器内部缩至 256，恒 1）。 */
function exportRenderScale(): number {
  return exportMeta.value.scaled ? exportScalePct.value / 100 : 1
}

/** 弹窗展示尺寸：保存 = 输出原尺寸；导出按档位（ICO 等比缩至 256 内）。 */
const exportSize = computed(() => {
  const out = outSize.value
  const scale =
    saveMode.value === 'save'
      ? 1
      : exportMeta.value.scaled
        ? exportScalePct.value / 100
        : Math.min(1, 256 / Math.max(out.width, out.height))
  return `${Math.round(out.width * scale)} × ${Math.round(out.height * scale)}`
})

/** 统一编码出口：save 按原格式（有损走质量滑杆）；export 的 BMP/ICO 走手写编码器。 */
async function encodeCurrent(canvas: HTMLCanvasElement, mode: 'save' | 'export'): Promise<Blob> {
  if (mode === 'save') {
    const mime = saveBackMime.value
    if (!mime) throw new Error('当前格式不支持写回，请改用导出副本')
    return toBlob(canvas, mime, saveBackLossy.value ? exportQuality.value / 100 : undefined)
  }
  const meta = exportMeta.value
  if (meta.fmt === 'bmp') return canvasToBmpBlob(canvas)
  if (meta.fmt === 'ico') return canvasToIcoBlob(canvas)
  return toBlob(canvas, meta.mime, meta.quality ? exportQuality.value / 100 : undefined)
}

let estimateToken = 0

/** 预计大小：真实编码一次测体积（防抖 300ms），保存/导出方式分别计算。 */
async function refreshEstimate(): Promise<void> {
  const token = ++estimateToken
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (token !== estimateToken || !saveOpen.value || !img.value) return
  try {
    const mode = saveMode.value
    const canvas = finishPipeline(
      baseCanvasOf(state.value),
      state.value.mosaics,
      state.value.adjust,
      mode === 'save' ? 1 : exportRenderScale(),
    )
    const blob = await encodeCurrent(canvas, mode)
    if (token !== estimateToken) return
    exportEstimate.value = humanSize(blob.size)
  } catch {
    exportEstimate.value = '—'
  }
}

function openSaveDialog(): void {
  if (!img.value || !props.filePath) return
  exitModes()
  // 原格式可写回默认「保存」，否则自动落「导出副本」
  saveMode.value = canSaveBack() ? 'save' : 'export'
  saveOpen.value = true
  void refreshEstimate()
}

/** 弹窗打开时刷新缩略图（当前效果快照）。 */
watch(saveOpen, async (open) => {
  if (!open) return
  await nextTick()
  const canvas = exportPreviewRef.value
  if (!canvas || !img.value) return
  const src = finishPipeline(baseCanvasOf(state.value), state.value.mosaics, state.value.adjust, 1)
  canvas.width = 128
  canvas.height = 96
  const ctx = canvas.getContext('2d')!
  const s = Math.min(128 / src.width, 96 / src.height)
  const dw = src.width * s
  const dh = src.height * s
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, (128 - dw) / 2, (96 - dh) / 2, dw, dh)
})

watch([saveMode, exportFormat, exportQuality, exportScalePct], () => {
  void refreshEstimate()
})

/** 弹窗确认：按当前方式执行（写回原文件 / 导出副本）。 */
async function confirmSaveDialog(): Promise<void> {
  if (saveMode.value === 'save') await doSave()
  else await doExport()
}

/** 导出：编码后写「原名-编辑.<fmt>」到原目录。 */
async function doExport(): Promise<void> {
  if (!img.value || !props.filePath || busy.value) return
  busy.value = true
  try {
    const canvas = finishPipeline(
      baseCanvasOf(state.value),
      state.value.mosaics,
      state.value.adjust,
      exportRenderScale(),
    )
    const blob = await encodeCurrent(canvas, 'export')
    const dir = props.filePath.slice(0, props.filePath.lastIndexOf('\\') + 1) ||
      props.filePath.slice(0, props.filePath.lastIndexOf('/') + 1)
    const dot = props.filePath.lastIndexOf('.')
    const stem = props.filePath.slice(dir.length, dot > dir.length ? dot : undefined)
    const target = `${dir}${stem}-编辑.${exportMeta.value.ext}`
    const result = await writeFile(target, await blobToBase64(blob))
    if (result.ok) {
      saveOpen.value = false
      showToast(`已导出：${result.path}`)
    } else {
      showToast(`导出失败：${result.error}`, 'error')
    }
  } catch (error) {
    showToast(`导出失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  } finally {
    busy.value = false
  }
}

/* —— Toast —— */
/* —— 菜单开合 —— */
function toggleMenu(name: '' | 'transform' | 'mosaic'): void {
  menuOpen.value = menuOpen.value === name ? '' : name
}

function onDocPointerDown(e: PointerEvent): void {
  if (!menuOpen.value) return
  if (dockRef.value?.contains(e.target as Node)) return
  menuOpen.value = ''
}

function togglePanel(): void {
  panelOpen.value = !panelOpen.value
  if (panelOpen.value) exitModes()
  else menuOpen.value = ''
}

/* —— 快捷键 —— */
function onKeyDown(e: KeyboardEvent): void {
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase()
    if (key === 'o') {
      e.preventDefault()
      void pickFile()
    } else if (key === 'l') {
      e.preventDefault()
      rotate(3)
    } else if (key === 'r') {
      e.preventDefault()
      rotate(1)
    } else if (key === 'z' && !e.shiftKey) {
      e.preventDefault()
      undo()
    } else if ((key === 'z' && e.shiftKey) || key === 'y') {
      e.preventDefault()
      redo()
    } else if (key === 's') {
      e.preventDefault()
      void doSave()
    } else if (key === '0') {
      e.preventDefault()
      zoomFit()
    } else if (key === '1') {
      e.preventDefault()
      zoomActual()
    }
    return
  }
  if (e.key === 'Escape') {
    if (saveOpen.value) saveOpen.value = false
    else if (menuOpen.value) menuOpen.value = ''
    else if (mode.value === 'crop') cancelCrop()
    else if (mode.value === 'mosaic') exitModes()
  }
}

/* —— 生命周期 —— */
let resizeObserver: ResizeObserver | null = null

onMounted(async () => {
  document.addEventListener('pointerdown', onDocPointerDown)
  window.addEventListener('keydown', onKeyDown)

  if (!props.filePath) {
    loading.value = false
    return
  }
  try {
    const result = await readFile(props.filePath)
    if (!result.ok) {
      loadError.value = result.error
    } else {
      const image = new Image()
      image.src = result.dataUrl
      await image.decode()
      img.value = image
      fileName.value = result.fileName
      byteSize.value = result.byteSize
      loading.value = false
      await nextTick()
      redraw()
      resizeObserver = new ResizeObserver(() => redraw())
      if (viewportRef.value) resizeObserver.observe(viewportRef.value)
    }
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  window.removeEventListener('keydown', onKeyDown)
  resizeObserver?.disconnect()
})

/* —— 空态打开 —— */
async function pickFile(): Promise<void> {
  await openFile(dirty.value)
}

/* —— 测试钩子（旁路，仅测试模式暴露到 window；见 ./testing.ts）—— */

/** 全尺寸渲染当前状态的像素统计：尺寸 + 左右/上下半区平均色。 */
function computeRenderStats(): PhotoRenderStats {
  const image = img.value
  if (!image) throw new Error('图片未加载')
  const canvas = renderPipeline(image, state.value, 1)
  const ctx = canvas.getContext('2d')!
  const { width: w, height: h } = canvas
  const data = ctx.getImageData(0, 0, w, h).data
  const avg = (x0: number, y0: number, x1: number, y1: number) => {
    let r = 0
    let g = 0
    let b = 0
    let count = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const offset = (y * w + x) * 4
        r += data[offset] ?? 0
        g += data[offset + 1] ?? 0
        b += data[offset + 2] ?? 0
        count++
      }
    }
    return count
      ? { r: Math.round(r / count), g: Math.round(g / count), b: Math.round(b / count) }
      : { r: 0, g: 0, b: 0 }
  }
  const midX = Math.floor(w / 2)
  const midY = Math.floor(h / 2)
  return {
    width: w,
    height: h,
    leftAvg: avg(0, 0, midX, h),
    rightAvg: avg(midX, 0, w, h),
    topAvg: avg(0, 0, w, midY),
    bottomAvg: avg(0, midY, w, h),
  }
}

/**
 * 合成指针序列拖拽剪裁框手柄：pointerdown 于框中心、move 位移 (ddx, ddy)
 * （归一化，按当前显示尺寸换算像素）、up 收尾——走 CropOverlay 真实事件链。
 */
function dragCropHandle(handle: string, ddx: number, ddy: number): void {
  const layer = document.querySelector('.crop-layer')
  const box = layer?.querySelector('.crop-box')
  const hd = layer?.querySelector(`.hd.${handle}`)
  if (
    !(layer instanceof HTMLElement) ||
    !(box instanceof HTMLElement) ||
    !(hd instanceof HTMLElement)
  ) {
    throw new Error(`剪裁层未就绪（handle=${handle}）`)
  }
  const rect = box.getBoundingClientRect()
  const x0 = rect.left + rect.width / 2
  const y0 = rect.top + rect.height / 2
  const base = { pointerId: 4242, bubbles: true, cancelable: true }
  hd.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x0, clientY: y0 }))
  layer.dispatchEvent(
    new PointerEvent('pointermove', {
      ...base,
      clientX: x0 + ddx * dispW.value,
      clientY: y0 + ddy * dispH.value,
    }),
  )
  layer.dispatchEvent(new PointerEvent('pointerup', base))
}

// 注册真实组件函数（模块级引用；只有测试模式页面才把它暴露到 window）
registerPhotoTestApi({
  snapshot: () => ({
    ready: !!img.value,
    loadError: loadError.value,
    fileName: fileName.value,
    mode: mode.value,
    state: cloneState(state.value),
    cropDraft: cropDraft.value ? { ...cropDraft.value } : null,
    fullWidth: fullSize.value.width,
    fullHeight: fullSize.value.height,
    outWidth: outSize.value.width,
    outHeight: outSize.value.height,
    viewWidth: dispW.value,
    viewHeight: dispH.value,
    viewAspect: dispW.value / Math.max(1, dispH.value),
    dirty: dirty.value,
  }),
  renderStats: computeRenderStats,
  selectRatio,
  applyCrop,
  cancelCrop,
  setDraft: (crop: PhotoCrop) => {
    if (mode.value !== 'crop') throw new Error('不在剪裁模式，无法设置草稿')
    cropDraft.value = { ...crop }
  },
  dragDraft: dragCropHandle,
  rotate,
  flip,
  undo,
})
</script>

<template>
  <div class="photo-page">
    <header class="ph-top">
      <span class="ph-app">照片</span>
      <button class="ph-open" type="button" title="打开另一张图片（Ctrl+O）" @click="pickFile"><svg class="tico" viewBox="0 0 24 24" v-html="icons.open" />打开图片</button>
      <span v-if="img" class="ph-file">{{ fileName }}</span>
      <span v-if="img" class="ph-meta">原始 {{ img.naturalWidth }} × {{ img.naturalHeight }} · {{ humanSize(byteSize) }} · 显示 {{ zoomLabel }}</span>
      <span class="ph-hist">
        <button class="ph-tbtn" type="button" :disabled="!canUndo || !img" title="撤销（Ctrl+Z）" @click="undo"><svg class="tico" viewBox="0 0 24 24" v-html="icons.undo" /></button>
        <button class="ph-tbtn" type="button" :disabled="!canRedo || !img" title="重做（Ctrl+Shift+Z）" @click="redo"><svg class="tico" viewBox="0 0 24 24" v-html="icons.redo" /></button>
        <button class="ph-tbtn" type="button" :disabled="(!canUndo && !canRedo) || !img" title="重置全部编辑" @click="resetAll"><svg class="tico" viewBox="0 0 24 24" v-html="icons.reset" /></button>
      </span>
      <!-- 无边框窗口自绘控制（全局 window: 通道） -->
      <span class="ph-wingrp">
        <button class="ph-winbtn" type="button" title="最小化" @click="minimizeWindow()"><svg class="tico" viewBox="0 0 24 24" v-html="icons.winMin" /></button>
        <button class="ph-winbtn" type="button" title="最大化 / 还原" @click="toggleMaximizeWindow()"><svg class="tico" viewBox="0 0 24 24" v-html="icons.winMax" /></button>
        <button class="ph-winbtn close" type="button" title="关闭" @click="closeWindow()"><svg class="tico" viewBox="0 0 24 24" v-html="icons.winClose" /></button>
      </span>
    </header>

    <div class="ph-work">
      <div ref="viewportRef" class="ph-canvas" @wheel="onWheel">
        <div v-if="loading" class="ph-placeholder">正在读取图片…</div>
        <div v-else-if="loadError" class="ph-placeholder ph-error">{{ loadError }}</div>
        <div v-else-if="!img" class="ph-empty">
          <p>未指定要打开的图片。</p>
          <button class="ph-empty-btn" type="button" @click="pickFile">打开图片</button>
        </div>
        <template v-else>
          <div ref="shotRef" class="ph-shot" :style="{ width: dispW + 'px', height: dispH + 'px' }">
            <canvas
              ref="canvasRef"
              :class="{ painting: mode === 'mosaic' }"
              @pointerdown="onCanvasDown"
              @pointermove="onCanvasMove"
              @pointerup="onCanvasUp"
              @pointercancel="onCanvasUp"
            />
            <CropOverlay
              v-if="mode === 'crop' && cropDraft"
              :crop="cropDraft"
              :ratio="cropRatioNorm"
              :width="dispW"
              :height="dispH"
              :pixel-width="fullSize.width"
              :pixel-height="fullSize.height"
              @update:crop="onDraftUpdate"
            />
          </div>
          <div v-if="dirty" class="ph-state"><span class="dot" />{{ editSummary || '未保存更改' }}</div>
        </template>

        <!-- 保存 / 导出弹层（默认写回原文件） -->
        <div v-if="saveOpen" class="ph-scrim" @pointerdown.self="saveOpen = false">
          <div class="ph-export-card">
            <div class="ex-head">
              <h3>保存图像</h3>
              <button class="ph-tbtn" type="button" title="关闭" @click="saveOpen = false"><svg class="tico" viewBox="0 0 24 24" v-html="icons.x" /></button>
            </div>
            <div class="ex-preview">
              <canvas ref="exportPreviewRef" class="ex-thumb" />
              <div class="ex-info">
                <span class="k">图像尺寸</span><span class="v">{{ exportSize }}</span>
                <span class="k">预计大小</span><span class="v">{{ exportEstimate }}</span>
              </div>
            </div>
            <div class="ex-row">
              <span class="lab">方式</span>
              <span class="ph-chips">
                <button class="ph-chip" :class="{ on: saveMode === 'save' }" :disabled="!canSaveBack()" type="button" title="写回原文件，保持原格式" @click="saveMode = 'save'">保存</button>
                <button class="ph-chip" :class="{ on: saveMode === 'export' }" type="button" title="另存副本，可选格式" @click="saveMode = 'export'">存为副本</button>
              </span>
            </div>
            <p class="ex-desc">
              {{ saveMode === 'save'
                ? `写回原文件，保持原格式${saveBackLossy ? '，质量可调' : ''}`
                : (canSaveBack() ? exportMeta.desc : `${fileExt()} 不支持直接写回，已为你切到导出副本。${exportMeta.desc}`) }}
            </p>
            <div v-if="saveMode === 'export'" class="ex-row">
              <span class="lab">格式</span>
              <span class="ph-chips">
                <button v-for="f in EXPORT_FORMATS" :key="f.fmt" class="ph-chip" :class="{ on: exportFormat === f.fmt }" type="button" @click="exportFormat = f.fmt">{{ f.fmt.toUpperCase() }}</button>
              </span>
            </div>
            <div v-if="(saveMode === 'export' && exportMeta.quality) || (saveMode === 'save' && saveBackLossy)" class="ex-row">
              <span class="lab">质量</span>
              <input v-model.number="exportQuality" class="ph-range" type="range" min="40" max="100" />
              <span class="ex-qval">{{ exportQuality }}</span>
            </div>
            <div v-if="saveMode === 'export' && exportMeta.scaled" class="ex-row">
              <span class="lab">尺寸</span>
              <span class="ph-chips">
                <button v-for="pct in [100, 75, 50]" :key="pct" class="ph-chip" :class="{ on: exportScalePct === pct }" type="button" @click="exportScalePct = pct">{{ pct }}%</button>
              </span>
            </div>
            <div class="ex-actions">
              <button class="ex-cancel" type="button" @click="saveOpen = false">取消</button>
              <button class="ex-save" type="button" :disabled="busy" @click="confirmSaveDialog">
                <svg class="tico" viewBox="0 0 24 24" v-html="icons.download" />{{ busy ? '保存中…' : saveMode === 'save' ? '保存' : '保存副本' }}
              </button>
            </div>
          </div>
        </div>

      </div>

      <aside v-if="panelOpen" class="ph-panel">
        <div class="pp-head">
          <h3>效果调节</h3>
          <button class="pp-reset" type="button" @click="resetAdjust">重置</button>
        </div>
        <div class="pp-block">
          <div class="pp-label"><span>亮度</span><b>{{ fmtSigned(state.adjust.brightness) }}</b></div>
          <input class="ph-range" type="range" min="-50" max="50" :value="state.adjust.brightness" @input="onAdjustInput('brightness', Number(($event.target as HTMLInputElement).value))" @change="onAdjustChange" />
        </div>
        <div class="pp-block">
          <div class="pp-label"><span>对比度</span><b>{{ fmtSigned(state.adjust.contrast) }}</b></div>
          <input class="ph-range" type="range" min="-50" max="50" :value="state.adjust.contrast" @input="onAdjustInput('contrast', Number(($event.target as HTMLInputElement).value))" @change="onAdjustChange" />
        </div>
        <div class="pp-block">
          <div class="pp-label"><span>饱和度</span><b>{{ fmtSigned(state.adjust.saturation) }}</b></div>
          <input class="ph-range" type="range" min="-100" max="100" :value="state.adjust.saturation" @input="onAdjustInput('saturation', Number(($event.target as HTMLInputElement).value))" @change="onAdjustChange" />
        </div>
        <div class="pp-block">
          <div class="pp-label"><span>色温</span><b>{{ fmtSigned(state.adjust.temperature) }}</b></div>
          <input class="ph-range warm" type="range" min="-50" max="50" :value="state.adjust.temperature" @input="onAdjustInput('temperature', Number(($event.target as HTMLInputElement).value))" @change="onAdjustChange" />
        </div>
        <div class="pp-block">
          <div class="pp-label"><span>模糊</span><b>{{ state.adjust.blur === 0 ? '关' : `${state.adjust.blur}px` }}</b></div>
          <input class="ph-range" type="range" min="0" max="10" :value="state.adjust.blur" @input="onAdjustInput('blur', Number(($event.target as HTMLInputElement).value))" @change="onAdjustChange" />
        </div>
        <p class="pp-note">调节实时预览，可与剪裁、马赛克叠加生效；导出时按当前效果输出（模糊半径按输出分辨率等效换算）。</p>
      </aside>
    </div>

    <footer v-if="img" ref="dockRef" class="ph-dock">
      <span class="ph-group">
        <button class="ph-pill" type="button" @click="toggleMenu('transform')">
          <svg class="tico" viewBox="0 0 24 24" v-html="icons.crop" />剪裁旋转<svg class="tico cv" viewBox="0 0 24 24" v-html="icons.chevron" />
        </button>
        <button class="ph-pill" :class="{ on: mode === 'mosaic' }" type="button" @click="toggleMenu('mosaic')">
          <svg class="tico" viewBox="0 0 24 24" v-html="icons.mosaic" />马赛克<svg class="tico cv" viewBox="0 0 24 24" v-html="icons.chevron" />
        </button>
        <button class="ph-pill" :class="{ on: panelOpen }" type="button" @click="togglePanel">
          <svg class="tico" viewBox="0 0 24 24" v-html="icons.sliders" />调节
        </button>
      </span>
      <span class="ph-savegrp">
        <!-- 剪裁确认组：紧靠保存（应用为主操作贴保存，取消在其左）；非剪裁模式整组隐藏 -->
        <template v-if="mode === 'crop'">
          <button class="ph-pill" type="button" @click="cancelCrop"><svg class="tico" viewBox="0 0 24 24" v-html="icons.x" />取消</button>
          <button class="ph-pill ok" type="button" @click="applyCrop"><svg class="tico" viewBox="0 0 24 24" v-html="icons.check" />应用剪裁</button>
        </template>
        <!-- 唯一落盘入口：弹窗默认「保存（写回原图）」，可切导出副本；Ctrl+S 仍直接写回 -->
        <button class="ph-export" type="button" :disabled="!filePath" title="保存：写回原文件或导出副本（Ctrl+S 直接写回）" @click="openSaveDialog">
          <svg class="tico" viewBox="0 0 24 24" v-html="icons.save" />保存
        </button>
      </span>

      <!-- 剪裁旋转菜单 -->
      <div v-if="menuOpen === 'transform'" class="ph-menu" role="menu">
        <p class="m-cap">旋转与翻转</p>
        <button class="m-item" type="button" @click="rotate(3)"><svg class="tico" viewBox="0 0 24 24" v-html="icons.rotL" />向左旋转 90°<span class="kbd">Ctrl+L</span></button>
        <button class="m-item" type="button" @click="rotate(1)"><svg class="tico" viewBox="0 0 24 24" v-html="icons.rotR" />向右旋转 90°<span class="kbd">Ctrl+R</span></button>
        <button class="m-item" type="button" @click="flip('h')"><svg class="tico" viewBox="0 0 24 24" v-html="icons.flipH" />水平翻转</button>
        <button class="m-item" type="button" @click="flip('v')"><svg class="tico" viewBox="0 0 24 24" v-html="icons.flipV" />垂直翻转</button>
        <div class="m-sep" />
        <p class="m-cap">剪裁比例</p>
        <button v-for="r in RATIOS" :key="r.key" class="m-item noico" :class="{ on: mode === 'crop' && activeRatioKey === r.key }" type="button" @click="selectRatio(r.key)">
          {{ r.label }}
          <svg v-if="mode === 'crop' && activeRatioKey === r.key" class="tico m-check" viewBox="0 0 24 24" v-html="icons.check" />
        </button>
      </div>

      <!-- 马赛克菜单 -->
      <div v-if="menuOpen === 'mosaic'" class="ph-menu" style="left: 148px" role="menu">
        <p class="m-cap">笔刷粗细（点击进入涂抹）</p>
        <button v-for="opt in [{ cell: 8, label: '细 · 8px 格' }, { cell: 16, label: '中 · 16px 格' }, { cell: 24, label: '粗 · 24px 格' }]" :key="opt.cell" class="m-item noico" :class="{ on: mode === 'mosaic' && mosaicCell === opt.cell }" type="button" @click="startMosaic(opt.cell)">
          {{ opt.label }}
          <svg v-if="mode === 'mosaic' && mosaicCell === opt.cell" class="tico m-check" viewBox="0 0 24 24" v-html="icons.check" />
        </button>
        <div class="m-sep" />
        <button class="m-item" type="button" :disabled="!state.mosaics.length" @click="clearMosaics"><svg class="tico" viewBox="0 0 24 24" v-html="icons.eraser" />清除全部马赛克</button>
      </div>
    </footer>

    <ToastViewport />
  </div>
</template>

<style scoped src="./photo.css"></style>
