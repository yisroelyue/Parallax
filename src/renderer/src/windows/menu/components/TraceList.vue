<script setup lang="ts">
/**
 * 轨迹列表：request / reply / agent.error 三种记录的只读渲染。
 * 对话「查看轨迹」弹窗与 Bot「查看过程 · 轨迹」页共用本组件；
 * 请求体与模型回复默认收起，请求展开时才序列化，避免一次渲染多条大 JSON。
 */
import { ref } from 'vue'
import type { TraceRecord, TraceToolCall } from '@shared/types'
import MarkdownView from '../../../components/MarkdownView.vue'
import { toolDisplayName } from '../tool-display'
import TraceRequestView from './TraceRequestView.vue'

defineProps<{ records: TraceRecord[] }>()

/**
 * 展开态与序列化缓存都按索引存：轨迹只追加不重排，
 * 刷新（Bot 运行中的实时重读）后同一位置的展开状态不会丢。
 */
const expanded = ref(new Set<number>())
const bodyCache = new Map<number, string>()

/** 请求体视图：默认「可读」，按索引记住哪些请求被切到了「原始」 */
const rawViews = ref(new Set<number>())

function isRaw(index: number): boolean {
  return rawViews.value.has(index)
}

function setRaw(index: number, raw: boolean): void {
  const next = new Set(rawViews.value)
  if (raw) next.add(index)
  else next.delete(index)
  rawViews.value = next
}

function isExpanded(index: number): boolean {
  return expanded.value.has(index)
}

function toggle(index: number): void {
  const next = new Set(expanded.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  expanded.value = next
}

function bodyText(index: number, record: TraceRecord): string {
  const cached = bodyCache.get(index)
  if (cached !== undefined) return cached
  let text: string
  try {
    text = JSON.stringify(record.body, null, 2) ?? '（空请求体）'
  } catch {
    text = String(record.body)
  }
  bodyCache.set(index, text)
  return text
}

/** 收起态摘要：消息条数与工具定义数量，足够判断这次请求的规模 */
function bodySummary(record: TraceRecord): string {
  const body = record.body as { messages?: unknown; tools?: unknown } | null | undefined
  if (!body || typeof body !== 'object') return ''
  const parts: string[] = []
  if (Array.isArray(body.messages)) parts.push(`${body.messages.length} 条消息`)
  if (Array.isArray(body.tools)) parts.push(`${body.tools.length} 个工具`)
  return parts.join(' · ')
}

/** 回复折叠时只展示规模，正文和工具参数留在展开区域。 */
function replySummary(record: TraceRecord): string {
  const parts: string[] = []
  if (record.content) parts.push(`${record.content.length} 字正文`)
  if (record.toolCalls?.length) parts.push(`${record.toolCalls.length} 个工具调用`)
  return parts.join(' · ') || '无文本回复'
}

function timeText(at: string | undefined): string {
  if (!at) return ''
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
}

function turnText(record: TraceRecord): string {
  return record.turn === undefined ? '' : `回合 ${record.turn}`
}

function metaText(record: TraceRecord, extra: Array<string | undefined> = []): string {
  return [turnText(record), ...extra, timeText(record.at)].filter(Boolean).join(' · ')
}

function durationText(ms: number | undefined): string {
  if (ms === undefined) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

function usageText(record: TraceRecord): string {
  const usage = record.usage
  if (!usage) return ''
  const parts: string[] = []
  if (usage.inputTokens !== undefined) parts.push(`输入 ${usage.inputTokens}`)
  if (usage.outputTokens !== undefined) parts.push(`输出 ${usage.outputTokens}`)
  if (!parts.length) return ''
  const cached = usage.cacheReadTokens ? ` · 缓存命中 ${usage.cacheReadTokens}` : ''
  return `${parts.join(' / ')} tokens${cached}`
}

function callArgs(call: TraceToolCall): string {
  try {
    return JSON.stringify(call.arguments ?? {}, null, 2)
  } catch {
    return String(call.arguments)
  }
}

function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(bytes / 1024)}KB`
}
</script>

<template>
  <ol class="trace-list">
    <li
        v-for="(record, index) in records"
        :key="`${record.at}-${index}`"
        class="trace-item"
        :class="{ 'is-error': record.type === 'agent.error' }"
    >
      <!-- LLM 请求：元数据 + 可选完整请求体 -->
      <template v-if="record.type === 'request'">
        <header class="trace-head">
          <span class="trace-tag is-request">请求</span>
          <span class="trace-model" :title="record.model">{{ record.model || '未知模型' }}</span>
          <span class="trace-meta">{{ metaText(record, [record.provider]) }}</span>
          <button
              v-if="!record.truncated"
              type="button"
              class="trace-toggle"
              :aria-expanded="isExpanded(index)"
              @click="toggle(index)"
          >
            {{ isExpanded(index) ? '收起' : '展开' }}
          </button>
        </header>
        <p v-if="!record.truncated && !isExpanded(index)" class="trace-summary">
          {{ bodySummary(record) || '请求体已收起' }}
        </p>
        <div v-else-if="!record.truncated" class="trace-detail">
          <p v-if="record.url" class="trace-field">
            <b>接口</b><code>{{ record.url }}</code>
          </p>
          <div class="trace-view-tabs" role="tablist" aria-label="请求体视图">
            <button
                type="button"
                class="trace-view-tab"
                :class="{ active: !isRaw(index) }"
                role="tab"
                :aria-selected="!isRaw(index)"
                @click="setRaw(index, false)"
            >可读</button>
            <button
                type="button"
                class="trace-view-tab"
                :class="{ active: isRaw(index) }"
                role="tab"
                :aria-selected="isRaw(index)"
                @click="setRaw(index, true)"
            >原始</button>
          </div>
          <TraceRequestView v-if="!isRaw(index)" :body="record.body" :model="record.model"/>
          <pre v-else class="trace-code">{{ bodyText(index, record) }}</pre>
        </div>
        <p v-if="record.truncated" class="trace-warn">
          单条记录过大（{{ sizeText(record.originalBytes) }}），正文已省略，仅保留元数据。
        </p>
      </template>

      <!-- LLM 回复：正文（Markdown）+ 工具调用；失败时显示错误 -->
      <template v-else-if="record.type === 'reply'">
        <header class="trace-head">
          <span class="trace-tag is-reply">回复</span>
          <span class="trace-model">{{ record.error ? '请求失败' : '模型输出' }}</span>
          <span class="trace-meta">{{ metaText(record, [durationText(record.durationMs), usageText(record)]) }}</span>
          <button v-if="!record.error" type="button" class="trace-toggle"
                  :aria-expanded="isExpanded(index)" @click="toggle(index)">
            {{ isExpanded(index) ? '收起' : '展开' }}
          </button>
        </header>
        <p v-if="record.error" class="trace-error">
          <b v-if="record.error.code">{{ record.error.code }}：</b>{{ record.error.message }}
        </p>
        <p v-else-if="!isExpanded(index)" class="trace-summary">{{ replySummary(record) }}</p>
        <template v-else>
          <MarkdownView v-if="record.content" class="trace-content" :text="record.content" />
          <p v-else-if="!record.toolCalls?.length" class="trace-summary">（无文本回复）</p>
          <div v-if="record.toolCalls?.length" class="trace-calls">
            <p class="trace-calls-label">工具调用 {{ record.toolCalls.length }}</p>
            <div v-for="(call, callIndex) in record.toolCalls" :key="call.id ?? callIndex" class="trace-call">
              <div class="trace-call-head">
                <span class="trace-call-name">{{ toolDisplayName(call.name) }}</span>
                <code class="trace-call-raw">{{ call.name }}</code>
              </div>
              <pre class="trace-call-args">{{ callArgs(call) }}</pre>
            </div>
          </div>
        </template>
        <p v-if="record.truncated" class="trace-warn">
          单条记录过大（{{ sizeText(record.originalBytes) }}），正文已省略，仅保留元数据。
        </p>
      </template>

      <!-- 对话级非 LLM 事件（当前只有 agent.error） -->
      <template v-else>
        <header class="trace-head">
          <span class="trace-tag is-event">错误</span>
          <span class="trace-model">{{ record.code || 'agent.error' }}</span>
          <span class="trace-meta">{{ metaText(record) }}</span>
        </header>
        <p class="trace-error">{{ record.message || '（无错误信息）' }}</p>
      </template>
    </li>
  </ol>
</template>

<style scoped>
.trace-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.trace-item {
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--surface);
}
.trace-item.is-error { border-color: color-mix(in srgb, var(--danger) 38%, var(--line-soft)); }

.trace-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.trace-tag {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-tag);
  font-size: 10px;
  line-height: 1.6;
}
.trace-tag.is-request { background: var(--info-soft); color: var(--info); }
.trace-tag.is-reply { background: var(--ok-soft); color: var(--ok); }
.trace-tag.is-event { background: var(--danger-soft); color: var(--danger); }
.trace-model {
  overflow: hidden;
  flex: none;
  max-width: 42%;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.trace-meta {
  overflow: hidden;
  flex: 1;
  color: var(--ink3);
  font-size: 10.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.trace-toggle {
  flex: none;
  margin-left: auto;
  padding: 1px 6px;
  border: 0;
  border-radius: var(--radius-tag);
  background: transparent;
  color: var(--ink3);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
}
.trace-toggle:hover { background: var(--hover); color: var(--ink); }

.trace-summary { margin: 6px 0 0; color: var(--ink3); font-size: 11px; }
.trace-content { margin-top: 6px; font-size: 12.5px; }

.trace-detail { margin-top: 7px; }
.trace-view-tabs {
  display: inline-flex;
  gap: 2px;
  margin: 4px 0 7px;
  padding: 2px;
  border-radius: 7px;
  background: var(--hover);
}
.trace-view-tab {
  padding: 2px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink3);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
}
.trace-view-tab:hover { color: var(--ink); }
.trace-view-tab.active { background: var(--surface); color: var(--ink); box-shadow: var(--shadow-card); }
.trace-field {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 3px;
  font-size: 10.5px;
}
.trace-field b { flex: none; color: var(--ink3); font-weight: 400; }
.trace-field code {
  overflow: hidden;
  color: var(--ink2);
  font-family: var(--font-code);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.trace-code {
  overflow: auto;
  max-height: 320px;
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: calc(var(--radius-control) - 2px);
  background: var(--sunken);
  color: var(--ink2);
  font: 11px/1.6 var(--font-code);
  white-space: pre-wrap;
  word-break: break-word;
}

.trace-calls { margin-top: 8px; }
.trace-calls-label { margin: 0 0 4px; color: var(--ink3); font-size: 10px; }
.trace-call {
  margin-top: 5px;
  padding: 6px 8px;
  border-radius: calc(var(--radius-control) - 2px);
  background: var(--sunken);
}
.trace-call-head { display: flex; align-items: baseline; gap: 6px; }
.trace-call-name { color: var(--ink); font-size: 11px; font-weight: 600; }
.trace-call-raw { color: var(--ink3); font: 10px var(--font-code); }
.trace-call-args {
  overflow: auto;
  max-height: 160px;
  margin: 4px 0 0;
  color: var(--ink2);
  font: 10.5px/1.6 var(--font-code);
  white-space: pre-wrap;
  word-break: break-word;
}

.trace-error { margin: 6px 0 0; color: var(--danger); font-size: 11.5px; line-height: 1.65; word-break: break-word; }
.trace-error b { font-weight: 600; }
.trace-warn { margin: 6px 0 0; color: var(--run); font-size: 10.5px; line-height: 1.6; }
</style>
