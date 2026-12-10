/**
 * 命令面板状态机：只处理 `/` 触发的命令匹配与键盘高亮。
 * 片段位于文本末尾（片段后只允许空白）才可见；
 * Esc / 确认只记录当前尾段（dismissedAt），片段一变即恢复弹出。
 */

import { reactive } from 'vue'
import { paletteRank, type PaletteItem } from '../../services/palette-filter'

export interface PanelState {
  visible: boolean
  items: PaletteItem[]
  selectedIndex: number
}

/** 命令面板固定置顶表序。 */
const COMMAND_ORDER = ['clear', 'cd']

/** 名称与 keywords 取最优匹配等级；都不命中返回 -1。 */
function bestRank(item: PaletteItem, keyword: string): number {
  const ranks = [item.name, ...(item.keywords ?? [])]
    .map((name) => paletteRank(name, keyword))
    .filter((rank) => rank >= 0)
  return ranks.length ? Math.min(...ranks) : -1
}

export interface PanelController {
  state: PanelState
  /** 输入文本变化时驱动 */
  updateQuery(text: string): void
  /** ↑↓ 循环移动高亮 */
  move(delta: number): void
  /** Esc：记录尾段收起，片段不变不复活 */
  dismiss(text: string): void
  /** 关闭：完全重置（含 Esc 标记） */
  hide(): void
}

export function createPanel(getItems: () => PaletteItem[]): PanelController {
  const state = reactive<PanelState>({ visible: false, items: [], selectedIndex: 0 })
  let dismissedAt = ''

  /** 尾段（`/` 到文本末尾）与匹配关键词。 */
  function segmentOf(text: string): { segment: string; keyword: string } | null {
    const at = text.lastIndexOf('/')
    if (at < 0) return null
    const segment = text.slice(at)
    const rest = segment.slice(1)
    const keyword = rest.split(/\s/, 1)[0]
    return { segment, keyword }
  }

  function updateQuery(text: string): void {
    const found = segmentOf(text)
    if (!found) {
      // 触发片段已被删除（例如执行命令后清空输入框）：下次重新输入同一命令应再次显示提示。
      dismissedAt = ''
      state.visible = false
      state.items = []
      state.selectedIndex = 0
      return
    }
    const { segment, keyword } = found
    const atTail = !/\S/.test(segment.slice(1 + keyword.length))
    const ranked = getItems()
      .map((item) => ({ item, rank: bestRank(item, keyword) }))
      .filter((entry) => entry.rank >= 0)
    if (!atTail || !ranked.length || segment === dismissedAt) {
      state.visible = false
      state.items = []
      state.selectedIndex = 0
      return
    }
    // 输入关键词时先按匹配等级排序；同等级沿用置顶表顺序，空关键词仍先显示置顶命令。
    ranked.sort((a, b) => {
      if (keyword && a.rank !== b.rank) return a.rank - b.rank
      const pa = COMMAND_ORDER.indexOf(a.item.name)
      const pb = COMMAND_ORDER.indexOf(b.item.name)
      if (pa >= 0 || pb >= 0) return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb)
      return a.rank - b.rank || a.item.name.localeCompare(b.item.name)
    })
    state.items = ranked.map((entry) => entry.item)
    state.selectedIndex = 0
    state.visible = true
  }

  function move(delta: number): void {
    const count = state.items.length
    if (!count) return
    state.selectedIndex = (state.selectedIndex + delta + count) % count
  }

  function dismiss(text: string): void {
    const found = segmentOf(text)
    dismissedAt = found?.segment ?? ''
    state.visible = false
  }

  function hide(): void {
    dismissedAt = ''
    state.visible = false
    state.items = []
    state.selectedIndex = 0
  }

  return { state, updateQuery, move, dismiss, hide }
}
