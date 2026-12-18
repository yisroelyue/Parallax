/**
 * 唤出卡（summon）布局常量：主进程定位与渲染层测量共用，
 * 避免两边各写一份尺寸导致收起/展开时窗口与卡片错位。
 */

/** 输入卡与消息卡宽度占所在屏幕宽度的比例。 */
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
/** 消息卡高度上限占工作区高度的比例。 */
export const SUMMON_COMPACT_MAX_RATIO = 0.55
/** 对话卡窗口顶部与工作区顶部的距离。 */
export const SUMMON_EXPANDED_TOP_OFFSET = 12
/** 卡片底边与工作区底部的距离。 */
export const SUMMON_BOTTOM_OFFSET = 0

/** 对话态两张卡片在同一透明窗口内的独立布局。 */
export interface SummonConversationLayout {
  /** 两张卡片相对于透明窗口的位置与尺寸。 */
  composer: { x: number; y: number; width: number; height: number }
  conversation: { x: number; y: number; width: number; height: number }
}

/** 主进程下发给渲染层的尺寸信息。 */
export interface SummonMetrics {
  /** 对话态使用固定窗口范围独立定位；消息态与帮助态沿用默认布局。 */
  conversationLayout: SummonConversationLayout | null
  /** 输入卡与消息卡宽度（不含左右透明留白）。 */
  messageCardWidth: number
  /** 对话卡独立宽度（不含左右透明留白）。 */
  conversationCardWidth: number
  /** 消息卡高度上限（不含上下留白）；渲染层用它限制卡片自然高度。 */
  compactMaxCardHeight: number
}
