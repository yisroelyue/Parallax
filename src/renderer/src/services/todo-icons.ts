/**
 * 待办抽屉的设计稿图标集：
 * 全部取自设计稿的内联 SVG（16 网格、1.3 描边、currentColor 单色）。
 * 类型图标（优化 / 修复 / 测试 / 设计 / 想法）与操作图标（加号 / 星标 / 删除 / 对勾 / 恢复）共用。
 */
import { defineComponent, h, type Component, type VNode } from 'vue'

/** 生成图标组件；保留 size / stroke-width / filled 参数，用法与 tabler 图标保持一致。 */
function glyph(name: string, shapes: () => VNode[], viewBox = '0 0 16 16'): Component {
  return defineComponent({
    name,
    props: {
      size: { type: Number, default: 16 },
      strokeWidth: { type: Number, default: 1.3 },
      filled: { type: Boolean, default: false },
    },
    setup(props) {
      return () =>
        h(
          'svg',
          {
            viewBox,
            width: props.size,
            height: props.size,
            fill: props.filled ? 'currentColor' : 'none',
            stroke: 'currentColor',
            'stroke-width': props.strokeWidth,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
          },
          shapes(),
        )
    },
  })
}

/* ---- 操作图标 ---- */

/** 设计稿 i-plus：新增 */
export const IconDesignPlus = glyph('DesignIconPlus', () => [
  h('path', { d: 'M8 3.4v9.2M3.4 8h9.2' }),
])

/** 设计稿 i-star：星标（filled 时实心） */
export const IconDesignStar = glyph('DesignIconStar', () => [
  h('path', { d: 'M8 2.3 9.77 6l3.93.5-2.9 2.7.73 3.9L8 11.23 4.47 13.1l.73-3.9-2.9-2.7L6.23 6z' }),
])

/** 设计稿 i-trash：删除 */
export const IconDesignTrash = glyph('DesignIconTrash', () => [
  h('path', { d: 'M3.1 5.3h9.8' }),
  h('path', { d: 'M6.4 5.3V3.7h3.2v1.6' }),
  h('path', { d: 'M4.6 5.3l.58 7a1.4 1.4 0 0 0 1.4 1.3h2.84a1.4 1.4 0 0 0 1.4-1.3l.58-7' }),
])

/** 设计稿勾选符号：圆形勾选框内的对勾 */
export const IconDesignCheck = glyph('DesignIconCheck', () => [
  h('path', { d: 'M3.4 8.3 6.4 11.3 12.6 4.9' }),
])

/** 设计稿 i-enter：编辑表单里「恢复为未完成」 */
export const IconDesignEnter = glyph('DesignIconEnter', () => [
  h('path', { d: 'M12.4 3.3v4.2a2 2 0 0 1-2 2H4' }),
  h('path', { d: 'M6.2 7.3 4 9.5l2.2 2.2' }),
])

/* ---- 类型图标（取设计稿「常规」分组的 6 个图标） ---- */

/** i-layout：分栏画板，用于「优化」 */
export const IconDesignLayout = glyph('DesignIconLayout', () => [
  h('rect', { x: 2.2, y: 2.6, width: 11.6, height: 10.8, rx: 2 }),
  h('path', { d: 'M6.4 2.6v10.8' }),
])

/** i-window：窗口，用于「修复」 */
export const IconDesignWindow = glyph('DesignIconWindow', () => [
  h('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1.8 }),
  h('path', { d: 'M2 6.2h12' }),
  h('circle', { cx: 4.4, cy: 4.6, r: 0.62, fill: 'currentColor', stroke: 'none' }),
])

/** i-search：放大镜，用于「测试」 */
export const IconDesignSearch = glyph('DesignIconSearch', () => [
  h('circle', { cx: 7.1, cy: 7.1, r: 3.9 }),
  h('path', { d: 'M10.1 10.1 13.4 13.4' }),
])

/** i-book：翻开的书，用于「设计」 */
export const IconDesignBook = glyph('DesignIconBook', () => [
  h('path', {
    d: 'M8 4.5C6.8 3.6 5.2 3.3 3 3.5v8.2c2.2-.2 3.8.1 5 1 1.2-.9 2.8-1.2 5-1V3.5c-2.2-.2-3.8.1-5 1z',
  }),
  h('path', { d: 'M8 4.5v8.2' }),
])

/** i-menu：列表卡片，用于「想法」 */
export const IconDesignMenu = glyph('DesignIconMenu', () => [
  h('rect', { x: 2.2, y: 2.6, width: 11.6, height: 10.8, rx: 2 }),
  h('path', { d: 'M5 6h6M5 9.4h3.6' }),
])

/** i-folder：文件夹，用于「整理」 */
export const IconDesignFolder = glyph('DesignIconFolder', () => [
  h('path', {
    d: 'M2.4 5.3a1.6 1.6 0 0 1 1.6-1.6h2.1l1.4 1.8h4.5a1.6 1.6 0 0 1 1.6 1.6v4.5a1.6 1.6 0 0 1-1.6 1.6H4a1.6 1.6 0 0 1-1.6-1.6z',
  }),
])
