/*
 * photo 编辑核心：编辑状态（纯数据）+ 渲染管线（变换 → 剪裁 → 马赛克 → 调节）+ 历史栈。
 * 坐标约定：crop 与马赛克点均为归一化值（0~1，相对各自步骤后的图像），
 * 撤销/重做即状态快照回放，管线幂等可重渲染。
 */

/** 变换：右旋 quarter 次 90°，再水平/垂直翻转。 */
export interface PhotoTransform {
  quarter: 0 | 1 | 2 | 3
  flipH: boolean
  flipV: boolean
}

/** 剪裁：归一化矩形，相对变换后的图像。 */
export interface PhotoCrop {
  x: number
  y: number
  w: number
  h: number
}

/** 马赛克一笔：归一化点列（相对剪裁后图像）+ 像素格档位（原图像素）。 */
export interface PhotoMosaic {
  points: { x: number; y: number }[]
  cell: number
}

/** 效果调节：contrast / temperature 均为 -50 ~ +50，0 为原始。 */
/** 调节项：亮度 / 对比度 / 饱和度 / 色温为 -50~50，模糊为 0~10。 */
export interface PhotoAdjust {
  brightness: number
  contrast: number
  saturation: number
  temperature: number
  blur: number
}

/** 调节滑杆键（App 面板输入通用化用）。 */
export type AdjustKey = keyof PhotoAdjust

/** 完整编辑状态：快照 = 深拷贝本对象。 */
export interface PhotoEditState {
  transform: PhotoTransform
  crop: PhotoCrop
  mosaics: PhotoMosaic[]
  adjust: PhotoAdjust
}

/** 初始状态：无变换、满幅、无马赛克、无调节。 */
export function createInitialState(): PhotoEditState {
  return {
    transform: { quarter: 0, flipH: false, flipV: false },
    crop: { x: 0, y: 0, w: 1, h: 1 },
    mosaics: [],
    adjust: { brightness: 0, contrast: 0, saturation: 0, temperature: 0, blur: 0 },
  }
}

/** 状态深拷贝（结构固定，手工逐层即可）。 */
export function cloneState(state: PhotoEditState): PhotoEditState {
  return {
    transform: { ...state.transform },
    crop: { ...state.crop },
    mosaics: state.mosaics.map((stroke) => ({
      points: stroke.points.map((p) => ({ ...p })),
      cell: stroke.cell,
    })),
    adjust: { ...state.adjust },
  }
}

/** 变换后尺寸：奇数次 90° 旋转宽高对调。 */
export function transformSize(
  width: number,
  height: number,
  quarter: number,
): { width: number; height: number } {
  return quarter % 2 === 1 ? { width: height, height: width } : { width, height }
}

function newCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

/** 变换步：旋转 + 翻转，返回新画布。 */
function applyTransform(img: CanvasImageSource, width: number, height: number, t: PhotoTransform): HTMLCanvasElement {
  const size = transformSize(width, height, t.quarter)
  const canvas = newCanvas(size.width, size.height)
  const ctx = canvas.getContext('2d')!
  ctx.save()
  ctx.translate(size.width / 2, size.height / 2)
  ctx.rotate((t.quarter * Math.PI) / 2)
  if (t.flipH) ctx.scale(-1, 1)
  if (t.flipV) ctx.scale(1, -1)
  // 绕中心变换后，源图中心对齐画布中心绘制
  ctx.drawImage(img, -width / 2, -height / 2, width, height)
  ctx.restore()
  return canvas
}

/**
 * 马赛克步：一笔 = 笔迹路径遮罩 + bbox 区域像素化（缩小再放大），
 * 格子大小随输出 scale 缩放（预览近似，导出按原像素）。
 */
function applyMosaicStroke(
  target: CanvasRenderingContext2D,
  stroke: PhotoMosaic,
  targetWidth: number,
  targetHeight: number,
  scale: number,
): void {
  if (stroke.points.length === 0) return
  // 目标坐标系的笔迹点与笔刷参数（笔刷直径 = 3 格，与设计图「细/中/粗」档位对应）
  const pts = stroke.points.map((p) => ({ x: p.x * targetWidth, y: p.y * targetHeight }))
  const grid = Math.max(1, stroke.cell * scale)
  const radius = (grid * 3) / 2

  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const left = Math.floor(Math.min(...xs) - radius)
  const top = Math.floor(Math.min(...ys) - radius)
  const right = Math.ceil(Math.max(...xs) + radius)
  const bottom = Math.ceil(Math.max(...ys) + radius)
  if (right <= left || bottom <= top) return

  const boxW = right - left
  const boxH = bottom - top

  // 笔迹遮罩：白色 stroke 路径，决定像素化作用的实际形状
  const mask = newCanvas(boxW, boxH)
  const mctx = mask.getContext('2d')!
  mctx.strokeStyle = '#fff'
  mctx.lineWidth = radius * 2
  mctx.lineCap = 'round'
  mctx.lineJoin = 'round'
  mctx.beginPath()
  mctx.moveTo(pts[0].x - left, pts[0].y - top)
  for (let i = 1; i < pts.length; i++) mctx.lineTo(pts[i].x - left, pts[i].y - top)
  // 单点（仅点击未拖动）也画出圆头
  mctx.lineTo(pts[pts.length - 1].x - left + 0.01, pts[pts.length - 1].y - top)
  mctx.stroke()

  // 像素化：整块 bbox 缩到格子级再放大回来
  const tiny = newCanvas(boxW / grid, boxH / grid)
  const tctx = tiny.getContext('2d')!
  tctx.drawImage(target.canvas, left, top, boxW, boxH, 0, 0, tiny.width, tiny.height)

  const pix = newCanvas(boxW, boxH)
  const pctx = pix.getContext('2d')!
  pctx.imageSmoothingEnabled = false
  pctx.drawImage(tiny, 0, 0, boxW, boxH)
  // 只保留笔迹覆盖区域
  pctx.globalCompositeOperation = 'destination-in'
  pctx.drawImage(mask, 0, 0)
  pctx.globalCompositeOperation = 'source-over'

  target.drawImage(pix, left, top)
}

/** 调节滤镜串：与设计图一致的近似（对比度线性、色温 hue 微偏 + 饱和度微增）。 */
/**
 * 调节 → ctx.filter：各滤镜分量按需拼接。
 * scale 为渲染比例（相对 base）：模糊半径随之缩放，预览与导出观感一致。
 */
function adjustFilter(adjust: PhotoAdjust, scale: number): string {
  const parts: string[] = []
  if (adjust.brightness) parts.push(`brightness(${1 + adjust.brightness * 0.01})`)
  if (adjust.contrast) parts.push(`contrast(${1 + adjust.contrast * 0.01})`)
  if (adjust.saturation) parts.push(`saturate(${1 + adjust.saturation * 0.01})`)
  if (adjust.temperature) {
    // 色温用色相偏移 + 增饱和近似（负偏蓝、正偏暖），饱和度略加增强冷暖感
    parts.push(`hue-rotate(${adjust.temperature * 0.44}deg)`)
    parts.push(`saturate(${1 + Math.abs(adjust.temperature) * 0.004})`)
  }
  if (adjust.blur) parts.push(`blur(${adjust.blur * scale}px)`)
  return parts.length ? parts.join(' ') : 'none'
}

/** 渲染基础层：变换 + 剪裁（全尺寸）。结果仅依赖 transform 与 crop，调用方可缓存。 */
export function renderBase(
  img: HTMLImageElement,
  transform: PhotoTransform,
  crop: PhotoCrop,
): HTMLCanvasElement {
  // 变换（旋转/翻转，始终按原始尺寸做，避免累积误差）
  const transformed = applyTransform(img, img.naturalWidth, img.naturalHeight, transform)
  // 剪裁：按 crop 归一化矩形取整像素
  const cw = Math.max(1, Math.round(transformed.width * crop.w))
  const ch = Math.max(1, Math.round(transformed.height * crop.h))
  const cx = Math.min(transformed.width - cw, Math.round(transformed.width * crop.x))
  const cy = Math.min(transformed.height - ch, Math.round(transformed.height * crop.y))
  const cropped = newCanvas(cw, ch)
  cropped.getContext('2d')!.drawImage(transformed, cx, cy, cw, ch, 0, 0, cw, ch)
  return cropped
}

/**
 * 渲染完成层：缩放 + 马赛克 + 调节。
 * base 为 renderBase 输出；scale < 1 输出缩小版（预览/交互实时用），1 为原图分辨率。
 */
export function finishPipeline(
  base: HTMLCanvasElement,
  mosaics: PhotoMosaic[],
  adjust: PhotoAdjust,
  scale = 1,
): HTMLCanvasElement {
  // 缩放到输出尺寸（预览时马赛克格子随之缩放，视觉与导出一致）
  let out = base
  if (scale !== 1) {
    out = newCanvas(base.width * scale, base.height * scale)
    const ctx = out.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(base, 0, 0, out.width, out.height)
  }

  // 马赛克（先像素化，再统一进调节，与设计图「叠加生效」语义一致）
  if (mosaics.length) {
    const ctx = out.getContext('2d')!
    for (const stroke of mosaics) applyMosaicStroke(ctx, stroke, out.width, out.height, scale)
  }

  // 调节（无调节直接返回，省一次全图拷贝）
  const filter = adjustFilter(adjust, scale)
  if (filter === 'none') return out
  const final = newCanvas(out.width, out.height)
  const fctx = final.getContext('2d')!
  fctx.filter = filter
  fctx.drawImage(out, 0, 0)
  return final
}

/** 渲染管线（一次到位）：源图 + 编辑状态 → 画布。保存 / 导出用。 */
export function renderPipeline(
  img: HTMLImageElement,
  state: PhotoEditState,
  scale = 1,
): HTMLCanvasElement {
  return finishPipeline(
    renderBase(img, state.transform, state.crop),
    state.mosaics,
    state.adjust,
    scale,
  )
}

/** 历史栈：快照数组 + 指针，push 截断 redo 分支，上限 50 步。 */
export class EditHistory {
  private stack: PhotoEditState[] = [createInitialState()]
  private index = 0
  private static readonly LIMIT = 50

  get current(): PhotoEditState {
    return this.stack[this.index]
  }

  get canUndo(): boolean {
    return this.index > 0
  }

  get canRedo(): boolean {
    return this.index < this.stack.length - 1
  }

  /** 提交一步：深拷贝入栈（截断 redo），超限时丢弃最早记录。 */
  push(state: PhotoEditState): void {
    this.stack.length = this.index + 1
    this.stack.push(cloneState(state))
    if (this.stack.length > EditHistory.LIMIT) this.stack.shift()
    this.index = this.stack.length - 1
  }

  undo(): PhotoEditState | null {
    if (!this.canUndo) return null
    this.index--
    return this.current
  }

  redo(): PhotoEditState | null {
    if (!this.canRedo) return null
    this.index++
    return this.current
  }
}
