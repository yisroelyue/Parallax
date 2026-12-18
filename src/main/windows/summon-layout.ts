import type { SummonConversationLayout } from '../../shared/summon'
import { SUMMON_PADDING_X, SUMMON_PADDING_Y } from '../../shared/summon'

interface Rect { x: number; y: number; width: number; height: number }
export interface SummonPosition { x: number; y: number }

/** 展开时使用固定坐标范围承载两张卡片，拖动只改变对话卡局部坐标。 */
export function conversationLayout(
  base: Rect,
  composerHeight: number,
  composerWidth: number,
  conversationWidth: number,
  position: SummonPosition | null,
  area: Rect,
): { bounds: Rect; layout: SummonConversationLayout; position: SummonPosition } {
  const composer = {
    x: base.x + Math.round((base.width - composerWidth) / 2),
    y: base.y + base.height - SUMMON_PADDING_Y - composerHeight,
    width: composerWidth,
    height: composerHeight,
  }
  const conversation = {
    x: position?.x ?? base.x + Math.round((base.width - conversationWidth) / 2),
    y: position?.y ?? base.y + SUMMON_PADDING_Y,
    width: conversationWidth,
    height: Math.max(40, base.height - SUMMON_PADDING_Y * 2 - composerHeight - 12),
  }
  // 覆盖标题可取回约束允许的全部位置，避免拖动中调整原生窗口引起输入卡抖动。
  const visibleWidth = Math.min(80, conversationWidth, area.width)
  const x = area.x - conversationWidth + visibleWidth - SUMMON_PADDING_X
  const y = area.y - SUMMON_PADDING_Y
  const bounds = {
    x, y,
    width: area.x + area.width - visibleWidth + conversationWidth + SUMMON_PADDING_X - x,
    height: Math.max(composer.y + composer.height, area.y + area.height - 40 + conversation.height) + SUMMON_PADDING_Y - y,
  }
  return {
    bounds,
    position: { x: conversation.x, y: conversation.y },
    layout: {
      composer: { ...composer, x: composer.x - x, y: composer.y - y },
      conversation: { ...conversation, x: conversation.x - x, y: conversation.y - y },
    },
  }
}

/** 保留可见的标题拖动区域，避免卡片被拖出屏幕后无法取回。 */
export function clampConversationPosition(position: SummonPosition, area: Rect, width: number): SummonPosition {
  const visibleWidth = Math.min(80, width, area.width)
  return {
    x: Math.round(Math.max(area.x - width + visibleWidth, Math.min(position.x, area.x + area.width - visibleWidth))),
    y: Math.round(Math.max(area.y, Math.min(position.y, area.y + area.height - 40))),
  }
}
