/**
 * 帧差判定的唯一实现：主进程的 desktopCapturer 回退路径与采集页的视频流共用同一套阈值与采样规则。
 */

export interface DiffRect { x: number; y: number; width: number; height: number }
export interface DiffRatios { global: number; local: number }

/** 单通道差值超过该值记为「变化像素」。 */
export const DIFF_PIXEL_DELTA = 12
/** 动作点附近局部区域的变化比例阈值（对勾选、弹窗等小变化敏感）。 */
export const DIFF_LOCAL_RATIO = 0.012
/** 整屏变化比例阈值（兜底：点菜单等导致远端区域变化）。 */
export const DIFF_GLOBAL_RATIO = 0.0005
/** 动作后等待画面变化的默认时长。 */
export const CHANGE_TIMEOUT_MS = 1500
/** 鼠标落点局部比对半径（物理像素）。 */
export const DIFF_FOCUS_RADIUS = 220

/**
 * 一次遍历同时算整屏变化比例与局部区域变化比例（按 2 像素步长采样）。
 * 两张位图须同尺寸、4 通道（RGBA/BGRA 都可，只比较前三个通道）。
 */
export function diffRatiosPixels(a: ArrayLike<number>, b: ArrayLike<number>, width: number, height: number, focus?: DiffRect): DiffRatios {
  if (!width || !height || a.length < width * height * 4 || b.length < width * height * 4) {
    return { global: 1, local: focus ? 1 : 0 }
  }
  const x0 = focus ? Math.max(0, Math.round(focus.x)) : 0
  const y0 = focus ? Math.max(0, Math.round(focus.y)) : 0
  const x1 = focus ? Math.min(width, Math.round(focus.x + focus.width)) : 0
  const y1 = focus ? Math.min(height, Math.round(focus.y + focus.height)) : 0
  let changed = 0
  let total = 0
  let localChanged = 0
  let localTotal = 0
  for (let row = 0; row < height; row += 2) {
    for (let col = 0; col < width; col += 2) {
      const i = (row * width + col) * 4
      const diff = Math.abs(a[i] - b[i]) > DIFF_PIXEL_DELTA
        || Math.abs(a[i + 1] - b[i + 1]) > DIFF_PIXEL_DELTA
        || Math.abs(a[i + 2] - b[i + 2]) > DIFF_PIXEL_DELTA
      total++
      if (diff) changed++
      if (focus && col >= x0 && col < x1 && row >= y0 && row < y1) {
        localTotal++
        if (diff) localChanged++
      }
    }
  }
  return {
    global: total ? changed / total : 0,
    local: localTotal ? localChanged / localTotal : 0,
  }
}

/** 局部或整屏任一比例超过阈值即判定画面已变化。 */
export function isChangeSignificant(ratios: DiffRatios): boolean {
  return ratios.local > DIFF_LOCAL_RATIO || ratios.global > DIFF_GLOBAL_RATIO
}

/** 物理落点在缩略图/帧差小图上的局部比对矩形。 */
export function focusRectForPoint(point: { x: number; y: number }, bounds: DiffRect, width: number, height: number, radius = DIFF_FOCUS_RADIUS): DiffRect {
  const scaleX = width / Math.max(1, bounds.width)
  const scaleY = height / Math.max(1, bounds.height)
  return {
    x: Math.round((point.x - bounds.x - radius) * scaleX),
    y: Math.round((point.y - bounds.y - radius) * scaleY),
    width: Math.round(radius * 2 * scaleX),
    height: Math.round(radius * 2 * scaleY),
  }
}
