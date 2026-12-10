<script setup lang="ts">
/**
 * 文件变更预览：Flutter FileChangesPanel 的移植。
 * 每条 = 头部（操作标签 + mono 路径 + 绿 +N/红 -N）+ sunken 底 diff 正文
 * （单行号槽 + +/- 符号 + 行底软色，行宽保底 700 横向滚动）。
 * 行号只留一列：删除行取旧行号、新增行取新行号、上下文行两者相同，
 * 所有行的行号右对齐在同一列，不会出现 +/- 行缩进错位。
 */
import { computed } from 'vue'
import type { FileChangePreview } from '@shared/chat'

const props = defineProps<{ changes: FileChangePreview[] }>()

const OP_LABELS: Record<string, string> = {
  create: '新建',
  delete: '删除',
  edit: '修改',
}

interface DiffRow {
  old: number | null
  new: number | null
  sign: ' ' | '+' | '-'
  text: string
}

/** 解析 unified diff：@@ 头重置行号，+/-/context 各自推进对应行号。 */
function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldLine = 0
  let newLine = 0
  for (const raw of diff.split('\n')) {
    if (
      raw.startsWith('---') ||
      raw.startsWith('+++') ||
      raw.startsWith('diff ') ||
      raw.startsWith('index ') ||
      raw.startsWith('\\')
    ) {
      continue
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      continue
    }
    if (raw.startsWith('+')) {
      rows.push({ old: null, new: newLine, sign: '+', text: raw.slice(1) })
      newLine++
    } else if (raw.startsWith('-')) {
      rows.push({ old: oldLine, new: null, sign: '-', text: raw.slice(1) })
      oldLine++
    } else {
      rows.push({ old: oldLine, new: newLine, sign: ' ', text: raw.slice(1) })
      oldLine++
      newLine++
    }
  }
  return rows
}

const parsed = computed(() =>
  props.changes.map((change) => ({ change, rows: parseDiff(change.diff) })),
)
</script>

<template>
  <div v-if="changes.length" class="fc-panel">
    <div v-for="{ change, rows } in parsed" :key="`${change.path}-${change.operation}`" class="fc-item">
      <header class="fc-head">
        <span class="fc-op" :class="change.operation">{{ OP_LABELS[change.operation] ?? change.operation }}</span>
        <span class="fc-path">{{ change.path }}</span>
        <span class="fc-count">+{{ change.additions }}</span>
        <span class="fc-count del">-{{ change.deletions }}</span>
      </header>
      <div class="fc-body">
        <table class="fc-rows">
          <tbody>
            <tr v-for="(row, index) in rows" :key="index" class="fc-row" :data-sign="row.sign">
              <td class="fc-ln">{{ row.old ?? row.new ?? '' }}</td>
              <td class="fc-sign">{{ row.sign === ' ' ? '' : row.sign }}</td>
              <td class="fc-text">{{ row.text || ' ' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="change.truncated" class="fc-truncated">diff 过长，已截断</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fc-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; }
.fc-item { min-width: 0; overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--raised); }
.fc-head { display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-bottom: 1px solid var(--line-soft); }
.fc-op { padding: 1px 7px; border-radius: 4px; background: var(--info-soft); color: var(--info); font-size: 10px; }
.fc-op.delete { background: var(--danger-soft); color: var(--danger); }
.fc-op.create { background: var(--ok-soft); color: var(--ok); }
.fc-path { overflow: hidden; color: var(--ink2); font-family: var(--font-code); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; }
.fc-count { margin-left: auto; color: var(--ok); font-family: var(--font-code); font-size: 10px; }
.fc-count.del { margin-left: 0; color: var(--danger); }
/* 代码区自己横向滚动：min-width 放在内层，外层才能被气泡列宽约束住 */
.fc-body { padding: 6px 0 10px; overflow-x: auto; background: var(--sunken); }
/* 用 table 布局：列宽由表格统一分配，行号 / 符号 / 代码三段在所有行之间逐列对齐 */
.fc-rows { width: 100%; min-width: 700px; border-collapse: collapse; table-layout: fixed; font-family: var(--font-code); font-size: 14px; line-height: 1.75; }
.fc-row[data-sign='+'] { background: var(--ok-soft); }
.fc-row[data-sign='-'] { background: var(--danger-soft); }
/* 行号/符号列用固定 px，不用 ch：--font-code 首选微软雅黑（非等宽），ch 随字体度量漂移 */
.fc-ln { width: 44px; padding: 0 6px 0 0; color: var(--ink3); font-variant-numeric: tabular-nums; text-align: right; vertical-align: top; white-space: nowrap; user-select: none; border-right: 1px solid var(--line-strong); }
.fc-sign { width: 18px; padding: 0 4px 0 0; color: var(--ink3); text-align: right; vertical-align: top; white-space: nowrap; user-select: none; }
.fc-row[data-sign='+'] .fc-sign { color: var(--ok); }
.fc-row[data-sign='-'] .fc-sign { color: var(--danger); }
.fc-text { padding: 0 0 0 8px; color: var(--body); white-space: pre; overflow-wrap: normal; }
.fc-truncated { margin: 4px 12px 2px; color: var(--ink3); font-size: 10px; }
</style>
