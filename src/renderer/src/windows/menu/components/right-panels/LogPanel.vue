<script setup lang="ts">
/** 会话日志面板：展示当前实体的工具调用、文件变更、记忆变更与错误等事件。 */
import { computed } from 'vue'
import type { SessionLogEntry, SessionLogKind } from '@shared/session'
import { chat } from '../../chat'

const props = defineProps<{ entityKey: string }>()

/** chat store 已按当前实体过滤并合并 Agent / Bot 日志；切换瞬间不显示上一实体的旧日志。 */
const logs = computed<SessionLogEntry[]>(() =>
  props.entityKey === chat.state.activeEntityKey ? chat.state.logs : [],
)

const KIND_LABELS: Record<SessionLogKind, string> = {
  tool: '调用工具',
  file: '文件变更',
  memory: '记忆变更',
  error: '错误',
  notice: '上报',
  question: '提问',
  answer: '回答',
  session: '会话',
  llm: '模型请求',
}

function actionLabel(entry: SessionLogEntry): string {
  if (entry.kind === 'file') return entry.message.includes('删除') ? '删除文件' : '编辑文件'
  return KIND_LABELS[entry.kind] ?? entry.kind
}

/** 日志数据里的文件路径作为第二行目标展示。 */
function targetOf(entry: SessionLogEntry): string {
  const data = entry.data
  if (data && typeof data === 'object' && 'path' in data) {
    const path = (data as { path?: unknown }).path
    if (typeof path === 'string') return path
  }
  return ''
}

function timeText(entry: SessionLogEntry): string {
  const date = new Date(entry.at)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
</script>

<template>
  <section class="panel-surface log-panel" aria-label="会话日志">
    <header class="log-heading">
      <h2>日志</h2>
      <span>{{ logs.length ? `最近 ${logs.length} 条` : '' }}</span>
    </header>
    <ol v-if="logs.length" class="log-list">
      <li v-for="entry in logs" :key="entry.seq" class="log-entry">
        <time class="log-time">{{ timeText(entry) }}</time>
        <div class="log-content">
          <p class="log-summary">
            <span class="log-action" :class="'is-' + entry.kind">{{ actionLabel(entry) }}</span>
            <span class="log-message" :title="entry.message">{{ entry.message }}</span>
          </p>
          <p v-if="targetOf(entry)" class="log-target is-file" :title="targetOf(entry)">{{ targetOf(entry) }}</p>
        </div>
      </li>
    </ol>
    <p v-else class="log-empty">暂无日志</p>
  </section>
</template>

<style scoped>
.log-panel { padding: 0; }
.log-heading { display: flex; align-items: center; justify-content: space-between; min-height: 42px; padding: 0 16px; border-bottom: 1px solid var(--agent-rule); }
.log-heading h2 { margin: 0; color: var(--agent-ink); font-size: 13px; font-weight: 600; }
.log-heading > span { color: var(--agent-faint); font-size: 11px; }
.log-list { margin: 0; padding: 4px 16px 8px; list-style: none; }
.log-entry { display: flex; min-width: 0; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--agent-rule); }
.log-entry:last-child { border-bottom: 0; }
.log-time { flex: none; padding-top: 1px; color: var(--agent-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.log-content { min-width: 0; flex: 1; }
.log-summary, .log-target { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-summary { display: flex; align-items: baseline; min-width: 0; gap: 6px; font-size: 12px; }
.log-action { flex: none; color: var(--agent-muted); }
.log-action.is-file, .log-action.is-tool { color: var(--agent-ink); }
.log-action.is-memory { color: var(--info); }
.log-action.is-error { color: var(--danger); }
.log-action.is-notice { color: var(--accent-deep); }
.log-message { flex: 1; min-width: 0; overflow: hidden; color: var(--agent-ink); text-overflow: ellipsis; white-space: nowrap; }
.log-target { margin-top: 4px; color: var(--agent-muted); font-size: 11px; }
.log-target.is-file { font-family: var(--font-code); }
.log-empty { margin: 12px 16px; color: var(--agent-muted); font-size: 11px; }
</style>
