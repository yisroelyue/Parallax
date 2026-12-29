/** 对话卡宽度占所在屏幕宽度的比例。 */
export const SUMMON_CONVERSATION_WIDTH_RATIO = 0.35
/** 卡片左右留白：透明窗口内为 CSS 阴影留的呼吸区。 */
export const SUMMON_PADDING_X = 16
/** 卡片上下透明留白，供窗口阴影使用。 */
export const SUMMON_PADDING_Y = 8
/** 对话卡窗口顶部与工作区顶部的距离。 */
export const SUMMON_EXPANDED_TOP_OFFSET = 12

/** 资料卡附着在对话卡的哪一侧。 */
export type SidePanelSide = 'left' | 'right'

/** 资料卡状态：主进程维护展开、附着侧与对话窗口可见性。 */
export interface SidePanelState {
  expanded: boolean
  side: SidePanelSide
  /** 对话窗口当前是否可见；隐藏时资料卡随之不可见，密码本照常计时自动锁定。 */
  conversationVisible: boolean
  /** 对话窗口是否全屏铺满工作区；全屏时自动展开资料卡并排显示，退出后恢复原几何。 */
  fullscreen: boolean
  /** 对话卡卡片宽度（不含透明留白）；展开资料卡或全屏时对话页据此锁定卡片宽度，不随窗口宽度重排。 */
  cardWidth: number
  /** 资料卡卡片宽度（含导航栏，不含外侧阴影留白）。 */
  panelWidth: number
}
