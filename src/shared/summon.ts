/**
 * 唤出卡（summon）布局常量：主进程定位与渲染层测量共用，
 * 避免两边各写一份尺寸导致收起/展开时窗口与卡片错位。
 */

/** 卡片宽度占当前显示器工作区宽度的比例；窗口宽度另加左右留白。 */
export const SUMMON_WIDTH_RATIO = 0.35
/** 窄屏兜底：比例算出的卡片过窄时至少保留该宽度。 */
export const SUMMON_MIN_CARD_WIDTH = 360
/** 卡片左右留白：透明窗口内为 CSS 阴影留的呼吸区。 */
export const SUMMON_PADDING_X = 36
/** 卡片上下留白，为输入卡向下扩散的投影预留空间。 */
export const SUMMON_PADDING_Y = 32
/** 消息卡无消息时的卡片高度（只有输入坞）。 */
export const SUMMON_COLLAPSED_CARD_HEIGHT = 60
/** 消息卡无消息时的窗口高度。 */
export const SUMMON_COLLAPSED_HEIGHT = SUMMON_COLLAPSED_CARD_HEIGHT + SUMMON_PADDING_Y * 2
/** 消息卡高度上限占工作区高度的比例。 */
export const SUMMON_COMPACT_MAX_RATIO = 0.55
/** 对话卡窗口顶部与工作区顶部的距离。 */
export const SUMMON_EXPANDED_TOP_OFFSET = 12
/** 卡片底边与工作区底部的距离。 */
export const SUMMON_BOTTOM_OFFSET = 28

/** 主进程下发给渲染层的尺寸信息。 */
export interface SummonMetrics {
  /** 消息卡高度上限（不含上下留白）；渲染层用它限制卡片自然高度。 */
  compactMaxCardHeight: number
}
