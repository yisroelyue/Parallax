<script setup lang="ts">
/** 会话详情弹窗：按实体读取上下文 / 轨迹 / 日志，切换页签时保留各自内容。 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { IconCheck, IconCopy, IconRefresh, IconX } from '@tabler/icons-vue'
import type { ContextMessage, ContextSnapshot, TraceRecord } from '@shared/types'
import { parseEntityKey, type SessionLogEntry, type SessionLogKind } from '@shared/session'
import TraceList from './TraceList.vue'

type DetailTab = 'context' | 'trace' | 'logs'
const props = withDefaults(defineProps<{
  initialTab: DetailTab
  /** 当前实体会话 key */
  entityKey?: string
  /** 聊天事件与正文增量变化时，合并刷新当前页签。 */
  refreshKey?: string
  /** 是否支持轨迹，由宿主的运行能力标记决定。 */
  supportsTrace?: boolean
  /** 在对话卡范围内显示弹窗，不覆盖输入框。 */
  embedded?: boolean
}>(), { entityKey: 'agent', supportsTrace: true })

const emit = defineEmits<{ (event: 'close'): void }>()
/** CLI 直连不生成模型请求轨迹，仅提供上下文与日志。 */
const showTrace = computed(() => props.supportsTrace)
const taskId = computed(() => {
  const entity = parseEntityKey(props.entityKey)
  return entity?.kind === 'bot' ? entity.taskId : undefined
})
const tab = ref<DetailTab>(props.initialTab === 'trace' && !showTrace.value ? 'context' : props.initialTab)
watch(showTrace, available => {
  if (!available && tab.value === 'trace') selectTab('context')
})
const snapshot = shallowRef<ContextSnapshot | null>(null)
const contextLoading = ref(false)
const contextError = ref('')
const records = shallowRef<TraceRecord[]>([])
const traceLoading = ref(false)
const traceError = ref('')
const logs = shallowRef<SessionLogEntry[]>([])
const logsLoading = ref(false)
const logsError = ref('')
let contextLoaded = false
let traceLoaded = false
let logsLoaded = false
let contextInFlight = false
let traceInFlight = false
let logsInFlight = false
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let disposed = false

function queueRefresh(): void {
  if (disposed || refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    const busy = tab.value === 'context' ? contextInFlight : tab.value === 'trace' ? traceInFlight : logsInFlight
    if (busy) { queueRefresh(); return }
    refresh()
  }, 300)
}

watch(() => props.refreshKey, () => {
  contextLoaded = false
  traceLoaded = false
  logsLoaded = false
  queueRefresh()
})

async function loadContext(): Promise<void> {
  if (contextInFlight) return
  contextInFlight = true
  contextLoading.value = true
  contextError.value = ''
  try {
    snapshot.value = await window.parallax.session.context(props.entityKey)
    contextLoaded = true
  } catch (value) {
    contextError.value = `上下文读取失败：${value instanceof Error ? value.message : String(value)}`
  } finally {
    contextLoading.value = false
    contextInFlight = false
  }
}

async function loadTrace(): Promise<void> {
  if (!showTrace.value || traceInFlight) return
  traceInFlight = true
  traceLoading.value = true
  traceError.value = ''
  try {
    records.value = await window.parallax.session.trace(props.entityKey)
    traceLoaded = true
  } catch (value) {
    traceError.value = `轨迹读取失败：${value instanceof Error ? value.message : String(value)}`
  } finally {
    traceLoading.value = false
    traceInFlight = false
  }
}

async function loadLogs(): Promise<void> {
  if (logsInFlight) return
  logsInFlight = true
  logsLoading.value = true
  logsError.value = ''
  try {
    logs.value = await window.parallax.session.logs(props.entityKey, 200)
    logsLoaded = true
  } catch (value) {
    logsError.value = `日志读取失败：${value instanceof Error ? value.message : String(value)}`
  } finally {
    logsLoading.value = false
    logsInFlight = false
  }
}

function selectTab(next: DetailTab): void {
  if (next === 'trace' && !showTrace.value) return
  tab.value = next
  if (next === 'context' && !contextLoaded) void loadContext()
  if (next === 'trace' && !traceLoaded) void loadTrace()
  if (next === 'logs' && !logsLoaded) void loadLogs()
}

function refresh(): void {
  if (tab.value === 'context') void loadContext()
  else if (tab.value === 'trace') void loadTrace()
  else void loadLogs()
}

const traceSummary = computed(() => {
  const counts = { request: 0, reply: 0, failure: 0 }
  for (const record of records.value) {
    if (record.type === 'request') counts.request += 1
    else if (record.type === 'reply') counts.reply += 1
    else counts.failure += 1
  }
  const parts = [`请求 ${counts.request}`, `回复 ${counts.reply}`]
  if (counts.failure) parts.push(`错误 ${counts.failure}`)
  return parts.join(' · ')
})

const ROLE_LABELS: Record<ContextMessage['role'], string> = {
  system: '系统',
  user: '用户',
  assistant: '助手',
  tool: '工具结果',
}

const LOG_KIND_LABELS: Record<SessionLogKind, string> = {
  session: '会话',
  tool: '工具',
  file: '文件',
  memory: '记忆',
  error: '错误',
  question: '提问',
  answer: '回答',
  notice: '上报',
  llm: '模型',
}

function logKindLabel(entry: SessionLogEntry): string {
  return LOG_KIND_LABELS[entry.kind] ?? entry.kind
}

function logTime(entry: SessionLogEntry): string {
  const date = new Date(entry.at)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 日志数据里的文件路径作为目标展示。 */
function logTarget(entry: SessionLogEntry): string {
  const data = entry.data
  if (data && typeof data === 'object' && 'path' in data) {
    const path = (data as { path?: unknown }).path
    if (typeof path === 'string') return path
  }
  return ''
}

/** 内部事件以 user 角色传输，展示时要和用户真实发言区分开；有 Bot 名就直接用 Bot 名当标签 */
function roleLabel(message: ContextMessage): string {
  return message.internal ? message.label || '应用事件' : ROLE_LABELS[message.role]
}

function roleTagClass(message: ContextMessage): string {
  return `ctx-tag-${message.internal ? 'internal' : message.role}`
}

/** 超过该字符量的条目默认折叠，点「展开全部」看全文 */
const CLIP_THRESHOLD = 500

/** 工具定义插在 system 前缀块末尾（系统提示词条目之后）；没有 system 条目时退到列表末尾 */
const toolsSlotIndex = computed(() => {
  const messages = snapshot.value?.messages ?? []
  let last = -1
  for (let index = 0; index < messages.length; index++) {
    if (messages[index].role === 'system') last = index
  }
  return messages.length ? (last >= 0 ? last : messages.length - 1) : -1
})

const expanded = ref(new Set<number>())
const copied = ref(false)
/** 工具定义节默认折叠 */
const toolsOpen = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

function isLong(message: ContextMessage): boolean {
  return message.text.length > CLIP_THRESHOLD
}

function isClipped(message: ContextMessage, index: number): boolean {
  return isLong(message) && !expanded.value.has(index)
}

function toggleExpand(index: number): void {
  const next = new Set(expanded.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  expanded.value = next
}

/** 复制用纯文本：按条目「角色（回合 N）：正文」逐段拼接；工具定义与 UI 一致，插在 system 前缀块之后 */
const displayText = computed(() => {
  const parts: string[] = []
  const current = snapshot.value
  if (!current) return ''
  if (current.notice) parts.push(current.notice)
  const toolsText = current.tools.length
    ? `工具定义：\n${current.tools
        .map((tool) => `- ${tool.name} — ${tool.description}`)
        .join('\n')}`
    : ''
  let toolsInserted = !toolsText
  current.messages.forEach((message, index) => {
    const head =
      message.turn !== undefined
        ? `${roleLabel(message)}（回合 ${message.turn}）`
        : roleLabel(message)
    const calls = message.toolCalls?.length
      ? `\n工具调用：${message.toolCalls.join('\n')}`
      : ''
    const cwd = message.cliCwd ? `\n工作目录（cwd）：${message.cliCwd}\n实际输入正文：\n` : ''
    parts.push(`${head}：${cwd}${message.text}${calls}`)
    if (!toolsInserted && index === toolsSlotIndex.value) {
      parts.push(toolsText)
      toolsInserted = true
    }
  })
  if (!toolsInserted) parts.push(toolsText)
  return parts.join('\n\n')
})

/** 复制全文：成功后图标短暂切为对勾（与 MarkdownView 代码块复制一致的模式）。 */
function copyAll(): void {
  const text = displayText.value
  if (!text.trim()) return
  void navigator.clipboard?.writeText(text).then(() => {
    copied.value = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => {
  if (tab.value === 'context') void loadContext()
  else if (tab.value === 'trace') void loadTrace()
  else void loadLogs()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(refreshTimer)
  window.removeEventListener('keydown', onKeydown)
  clearTimeout(copiedTimer)
})
</script>

<template>
  <Teleport to="body" :disabled="props.embedded">
    <div class="context-viewer-backdrop" :class="{ embedded: props.embedded }" @click.self="emit('close')">
      <section class="context-viewer" role="dialog" :aria-modal="!props.embedded" aria-label="对话详情">
        <header class="context-viewer-head">
          <div class="context-viewer-heading">
            <strong>对话详情</strong>
            <span v-if="taskId" class="context-viewer-task-id">任务 ID：{{ taskId }}</span>
          </div>
          <div class="context-viewer-actions">
            <button type="button" class="context-viewer-close" aria-label="关闭" @click="emit('close')">
              <IconX :size="16"/>
            </button>
          </div>
        </header>
        <nav class="context-viewer-tabs" role="tablist" aria-label="会话详情">
          <button type="button" class="context-viewer-tab" :class="{ active: tab === 'context' }"
                  role="tab" :aria-selected="tab === 'context'" @click="selectTab('context')">上下文</button>
          <button v-if="showTrace" type="button" class="context-viewer-tab" :class="{ active: tab === 'trace' }"
                  role="tab" :aria-selected="tab === 'trace'" @click="selectTab('trace')">轨迹</button>
          <button type="button" class="context-viewer-tab" :class="{ active: tab === 'logs' }"
                  role="tab" :aria-selected="tab === 'logs'" @click="selectTab('logs')">日志</button>
          <span v-if="tab === 'trace'" class="context-viewer-count">{{ traceSummary }}</span>
          <span v-else-if="tab === 'logs'" class="context-viewer-count">{{ logs.length }} 条</span>
          <div class="context-viewer-actions">
            <button v-if="tab === 'context'" type="button" class="context-viewer-copy"
                    :class="{ copied }" :aria-label="copied ? '已复制' : '复制全文'"
                    :title="copied ? '已复制' : '复制全文'" :disabled="!displayText" @click="copyAll">
              <IconCheck v-if="copied" :size="15"/>
              <IconCopy v-else :size="15"/>
            </button>
            <button type="button" class="context-viewer-refresh"
                    :disabled="tab === 'context' ? contextLoading : tab === 'trace' ? traceLoading : logsLoading"
                    :aria-label="tab === 'context' ? '刷新上下文' : tab === 'trace' ? '刷新轨迹' : '刷新日志'"
                    :title="tab === 'context' ? '刷新上下文' : tab === 'trace' ? '刷新轨迹' : '刷新日志'" @click="refresh">
              <IconRefresh :size="15"/>
            </button>
          </div>
        </nav>
        <div v-show="tab === 'context'" class="context-viewer-body" role="tabpanel">
          <p v-if="snapshot?.notice" class="context-viewer-empty">{{ snapshot.notice }}</p>
          <p v-if="contextLoading && !snapshot" class="context-viewer-empty">读取中…</p>
          <p v-else-if="contextError" class="context-viewer-error">{{ contextError }}</p>
          <template v-else-if="snapshot?.messages.length">
            <template v-for="(message, index) in snapshot.messages" :key="index">
              <article class="ctx-item">
                <header class="ctx-item-head">
                  <span class="ctx-tag" :class="roleTagClass(message)">
                    {{ roleLabel(message) }}
                  </span>
                  <span v-if="message.turn !== undefined" class="ctx-turn">回合 {{ message.turn }}</span>
                </header>
                <p v-if="message.cliCwd" class="ctx-text">工作目录（cwd）：{{ message.cliCwd }}</p>
                <p v-if="message.cliCwd" class="context-viewer-empty">实际输入正文</p>
                <p class="ctx-text" :class="{ clipped: isClipped(message, index) }">{{ message.text }}</p>
                <ul v-if="message.toolCalls?.length" class="ctx-calls">
                  <li v-for="(call, callIndex) in message.toolCalls" :key="callIndex">{{ call }}</li>
                </ul>
                <button
                    v-if="isLong(message)"
                    type="button"
                    class="ctx-expand"
                    @click="toggleExpand(index)"
                >
                  {{ isClipped(message, index) ? '展开全部' : '收起' }}
                </button>
              </article>
              <!-- 工具定义与消息条目共用同一套卡片 UI，跟在 system 前缀块之后 -->
              <section
                  v-if="snapshot.tools.length && index === toolsSlotIndex"
                  class="ctx-item"
              >
                <header class="ctx-item-head">
                  <span class="ctx-tag ctx-tag-tool">工具定义</span>
                  <span class="ctx-tools-count">{{ snapshot.tools.length }} 项</span>
                  <button
                      type="button"
                      class="ctx-expand ctx-tools-toggle"
                      :aria-expanded="toolsOpen"
                      @click="toolsOpen = !toolsOpen"
                  >
                    {{ toolsOpen ? '收起' : '展开' }}
                  </button>
                </header>
                <ul v-if="toolsOpen" class="ctx-tools-list">
                  <li v-for="tool in snapshot.tools" :key="tool.name">
                    <code class="ctx-tool-name">{{ tool.name }}</code>
                    <span class="ctx-tool-desc">{{ tool.description }}</span>
                  </li>
                </ul>
              </section>
            </template>
          </template>
          <p v-else class="context-viewer-empty">
            当前上下文为空，发送第一条消息后这里将展示当前对话的完整内容。
          </p>
        </div>
        <div v-if="showTrace" v-show="tab === 'trace'" class="context-viewer-body" role="tabpanel">
          <p v-if="traceLoading && !records.length" class="context-viewer-empty">读取中…</p>
          <p v-else-if="traceError" class="context-viewer-error">{{ traceError }}</p>
          <TraceList v-else-if="records.length" :records="records"/>
          <p v-else class="context-viewer-empty">
            当前上下文还没有轨迹，发送第一条消息后这里会记录每次 LLM 请求与回复。
          </p>
        </div>
        <div v-show="tab === 'logs'" class="context-viewer-body" role="tabpanel">
          <p v-if="logsLoading && !logs.length" class="context-viewer-empty">读取中…</p>
          <p v-else-if="logsError" class="context-viewer-error">{{ logsError }}</p>
          <template v-else-if="logs.length">
            <article v-for="entry in logs" :key="entry.seq" class="ctx-item">
              <header class="ctx-item-head">
                <span class="ctx-tag ctx-tag-system">{{ logKindLabel(entry) }}</span>
                <span class="ctx-turn">{{ logTime(entry) }}</span>
              </header>
              <p class="ctx-text">{{ entry.message }}</p>
              <p v-if="logTarget(entry)" class="ctx-log-target">{{ logTarget(entry) }}</p>
            </article>
          </template>
          <p v-else class="context-viewer-empty">当前会话还没有日志。</p>
        </div>
        <footer v-if="tab === 'context' && snapshot?.truncated" class="context-viewer-foot">
          内容过长已截断，仅展示前一部分。
        </footer>
        <footer v-else-if="tab !== 'context'" class="context-viewer-foot">
          请求报文属于当前会话；/clear 后旧会话目录保留在 sessions/ 下。
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.context-viewer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  /* safe：万一弹窗仍高出视口，退化为贴顶对齐而不是把标题栏裁出视口 */
  align-items: safe center;
  padding: 24px;
  background: var(--dialog-overlay);
}
.context-viewer {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  /* 尺寸用视口单位：grid 居中容器里 min(px, 100%) 的百分比会退化成 auto，内容多时弹窗被撑爆；
     calc 里的 48px 对应 backdrop 上下/左右各 24px 的 padding */
  width: min(820px, calc(100vw - 48px));
  height: min(90vh, calc(100vh - 48px));
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-card);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--ink);
  font-family: var(--font-ui);
}
.context-viewer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 6px;
}
.context-viewer-backdrop.embedded {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: stretch;
  padding: 12px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.context-viewer-backdrop.embedded .context-viewer {
  flex: 1;
  width: 100%;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.context-viewer-head strong { font-size: 13px; }
.context-viewer-heading { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.context-viewer-task-id { color: var(--ink3); font-size: var(--font-size-task-meta); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.context-viewer-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  margin: 0 14px 12px;
  border-bottom: 1px solid var(--line-soft);
}
.context-viewer-tab {
  margin-bottom: -1px;
  padding: 6px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--ink3);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.context-viewer-tab:hover { color: var(--ink); }
.context-viewer-tab.active { border-bottom-color: var(--accent); color: var(--ink); font-weight: 600; }
.context-viewer-count { margin-left: 10px; color: var(--ink3); font-size: 11px; }
.context-viewer-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}
.context-viewer-copy,
.context-viewer-refresh,
.context-viewer-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  cursor: pointer;
}
.context-viewer-copy:hover:not(:disabled),
.context-viewer-refresh:hover:not(:disabled),
.context-viewer-close:hover { background: var(--hover); color: var(--ink); }
.context-viewer-copy:disabled,
.context-viewer-refresh:disabled { opacity: 0.4; cursor: default; }
/* 已复制反馈：对勾 + 成功语义色 */
.context-viewer-copy.copied { color: var(--ok); }

/* —— 消息条目列表 —— */
.context-viewer-body {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 14px 12px;
  padding: 10px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--sunken);
}
.ctx-item {
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--surface);
}
.ctx-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.ctx-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 2px 7px;
  border-radius: var(--radius-tag);
  font-size: 11px;
  line-height: 1;
}
.ctx-tag-system { background: var(--sunken); color: var(--ink3); }
.ctx-tag-user { background: var(--accent-soft); color: var(--accent-deep); }
.ctx-tag-assistant { background: var(--info-soft); color: var(--info); }
.ctx-tag-tool { background: var(--ok-soft); color: var(--ok); }
.ctx-tag-internal { background: var(--sunken); color: var(--ink3); }
.ctx-turn {
  color: var(--ink3);
  font-size: 11px;
}
.ctx-text {
  margin: 0;
  color: var(--body);
  font-family: var(--font-code);
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}
/* 超长条目默认折叠（约 8 行），展开由按钮控制 */
.ctx-text.clipped {
  max-height: 132px;
  overflow: hidden;
}
.ctx-calls {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}
.ctx-calls li {
  color: var(--ink2);
  font-family: var(--font-code);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.ctx-expand {
  margin-top: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink3);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}
.ctx-expand:hover { color: var(--ink); }
.ctx-log-target {
  margin: 4px 0 0;
  color: var(--ink3);
  font-family: var(--font-code);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

/* —— 工具定义（与消息条目共用 ctx-item 卡片，仅列表区专属） —— */
.ctx-tools-count { color: var(--ink3); }
.ctx-tools-toggle { margin-top: 0; margin-left: auto; }
.ctx-tools-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}
.ctx-tools-list li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  font-size: 11px;
  line-height: 1.6;
}
.ctx-tool-name {
  flex: none;
  color: var(--ink);
  font-family: var(--font-code);
}
.ctx-tool-desc {
  color: var(--ink3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.context-viewer-empty {
  margin: 0;
  color: var(--ink3);
  font-size: 12px;
  line-height: 1.6;
}
.context-viewer-error { margin: 0; color: var(--danger); font-size: 12px; line-height: 1.6; }
.context-viewer-foot {
  padding: 0 14px 12px;
  color: var(--ink3);
  font-size: 11px;
}
</style>
