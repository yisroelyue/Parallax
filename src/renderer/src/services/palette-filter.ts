/**
 * 面板共用过滤：Flutter palette_filter.dart 的移植。
 * 只对名称（以及可选的 keywords，如 Bot 的中文标签）匹配，不匹配描述，忽略大小写，
 * 三级 rank：0 = 前缀命中；1 = 按 -_空白 分词后首字母缩写前缀命中；2 = 关键词作名称子序列。
 * 多个候选名取最优等级；rank < 0 视为不匹配。
 */

export interface PaletteItem {
  name: string
  description: string
  /** 显示在名称后面的功能标签。 */
  tag?: string
  /** 在匹配到的候选列表中置于最后。 */
  sortLast?: boolean
  /** 额外参与匹配的关键词（如 Bot 的功能标签），不显示 */
  keywords?: string[]
  /** 命令面板行内 16px 图标；Bot 面板不传 */
  icon?: string | import('vue').Component
  /** 图标底色：Bot 头像是透明 SVG 时垫在下面 */
  iconBg?: string
  /** 命令确认行为：immediate 清输入立即执行；prepareInput 写 `/名 ` 补参。Bot 面板不传 */
  behavior?: 'immediate' | 'prepareInput'
}

/** 名称按 -_空白 分词后的各词首字母缩写串（todo-all → ta）。 */
function initials(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
}

/** 计算匹配等级；不匹配返回 -1。 */
export function paletteRank(name: string, keyword: string): number {
  if (!keyword) return 0
  const lowerName = name.toLowerCase()
  const lowerKeyword = keyword.toLowerCase()
  if (lowerName.startsWith(lowerKeyword)) return 0
  if (initials(lowerName).startsWith(lowerKeyword)) return 1
  let matched = 0
  for (const ch of lowerName) {
    if (matched >= lowerKeyword.length) break
    if (ch === lowerKeyword[matched]) matched++
  }
  return matched >= lowerKeyword.length ? 2 : -1
}
