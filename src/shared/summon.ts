/**
 * 唤出卡（summon）布局常量：主进程定位与渲染层测量共用，
 * 避免两边各写一份尺寸导致收起/展开时窗口与卡片错位。
 */

/** 任务栏输入卡与快捷工具栏合计宽度占所在屏幕宽度的比例。 */
export const SUMMON_COMPOSER_WIDTH_RATIO = 0.25
/** 消息卡宽度占所在屏幕宽度的比例。 */
export const SUMMON_MESSAGE_WIDTH_RATIO = 0.25
/** 对话卡宽度占所在屏幕宽度的比例。 */
export const SUMMON_CONVERSATION_WIDTH_RATIO = 0.35
/** 卡片左右留白：透明窗口内为 CSS 阴影留的呼吸区。 */
export const SUMMON_PADDING_X = 16
/** 卡片上下透明留白，供消息卡边缘与输入条投影使用。 */
export const SUMMON_PADDING_Y = 8
/** 消息卡无消息时的卡片高度（只有输入坞）。 */
export const SUMMON_COLLAPSED_CARD_HEIGHT = 38
/** 消息卡无消息时的窗口高度。 */
export const SUMMON_COLLAPSED_HEIGHT = SUMMON_COLLAPSED_CARD_HEIGHT + SUMMON_PADDING_Y * 2
/**
 * 输入卡上方为「更多」横向菜单预留的透明空间：菜单高度 40 + 与输入卡的间距 12。
 * 常驻预留，展开菜单时无需改变窗口尺寸，避免透明窗口 setBounds 闪烁。
 */
export const SUMMON_MENU_RESERVE = 52
/** 消息卡高度上限占工作区高度的比例。 */
export const SUMMON_COMPACT_MAX_RATIO = 0.55
/** 对话卡窗口顶部与工作区顶部的距离。 */
export const SUMMON_EXPANDED_TOP_OFFSET = 12
/** 卡片底边与工作区底部的距离。 */
export const SUMMON_BOTTOM_OFFSET = 0

/** 对话卡在当前显示器工作区内的水平位置。 */
export type ConversationPosition = 'left' | 'center' | 'right'

/** 主进程下发给渲染层的尺寸信息。 */
export interface SummonMetrics {
  /** 任务栏输入卡与快捷工具栏的合计宽度（不含左右透明留白）。 */
  composerCardWidth: number
  /** 消息卡宽度（不含左右透明留白）。 */
  messageCardWidth: number
  /** 对话卡独立宽度（不含左右透明留白）。 */
  conversationCardWidth: number
  /** 消息卡高度上限（不含上下留白）；渲染层用它限制卡片自然高度。 */
  compactMaxCardHeight: number
}
