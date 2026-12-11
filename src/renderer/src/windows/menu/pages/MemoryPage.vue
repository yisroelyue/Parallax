<script setup lang="ts">
/**
 * 记忆页：展示记忆库里的长期记忆，供老大核对 Agent 记住了什么；
 * 支持行内编辑单条记忆（正文 + 分类，卡片 hover 出编辑按钮，Ctrl/⌘ + Enter 保存、Esc 取消）、
 * 删除单条记忆（行内二次确认）与「清空全部记忆」（二次确认后物理删除，不可恢复）。
 * 操作反馈统一走 showToast（services/toast.ts），页面内只保留读取失败态。
 * 数据来自 memory:list（memory-store 已按更新时间倒序），分类在渲染层过滤；
 * 编辑落库走 memory:update，成功后静默重取一次列表以对齐更新时间排序。
 */
import {computed, nextTick, onBeforeUnmount, onMounted, ref} from 'vue'
import {IconPencil, IconRefresh, IconTrash} from '@tabler/icons-vue'
import type {MemoryItem, MemoryKind} from '@shared/types'
import {showToast} from '../../../services/toast'

const emit = defineEmits<{cleared: []}>()

const KIND_LABELS: Record<MemoryKind, string> = {
  preference: '偏好',
  reference: '长期资料',
}

const FILTERS: Array<{key: MemoryKind | 'all'; label: string}> = [
  {key: 'all', label: '全部'},
  {key: 'preference', label: '偏好'},
  {key: 'reference', label: '长期资料'},
]

/** 编辑态可选分类（与 FILTERS 去掉「全部」一致） */
const KIND_OPTIONS: MemoryKind[] = ['preference', 'reference']

const items = ref<MemoryItem[]>([])
const filter = ref<MemoryKind | 'all'>('all')
const loading = ref(true)
const error = ref('')
const hoveredContent = ref('')
const tooltipPosition = ref({top: 0, left: 0})

/** 详情提示挂到 body，避免被右区滚动容器裁切。
 *  进入 200ms 才弹出、离开 150ms 才收起：扫过列表或手抖时不闪，浮层本身 pointer-events: none 不可交互。 */
const TOOLTIP_ENTER_DELAY = 200
const TOOLTIP_LEAVE_DELAY = 150
let tooltipEnterTimer: ReturnType<typeof setTimeout> | null = null
let tooltipLeaveTimer: ReturnType<typeof setTimeout> | null = null

function clearTooltipEnterTimer(): void {
  if (!tooltipEnterTimer) return
  clearTimeout(tooltipEnterTimer)
  tooltipEnterTimer = null
}

function clearTooltipLeaveTimer(): void {
  if (!tooltipLeaveTimer) return
  clearTimeout(tooltipLeaveTimer)
  tooltipLeaveTimer = null
}

/** 鼠标进入：取消待执行的收起，延迟到期后再计算位置并显示。 */
function showContentTooltip(event: MouseEvent, content: string): void {
  clearTooltipLeaveTimer()
  clearTooltipEnterTimer()
  const target = event.currentTarget as HTMLElement
  tooltipEnterTimer = setTimeout(() => {
    tooltipEnterTimer = null
    if (!target.isConnected) return
    const rect = target.getBoundingClientRect()
    tooltipPosition.value = {
      top: window.innerHeight - rect.bottom >= 200 ? rect.bottom + 6 : Math.max(8, rect.top - 206),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 288)),
    }
    hoveredContent.value = content
  }, TOOLTIP_ENTER_DELAY)
}

/** 鼠标移入浮层：取消待执行的收起，保证从条目跨到浮层时不消失。 */
function keepContentTooltip(): void {
  clearTooltipLeaveTimer()
}

/** 鼠标离开：默认延迟收起；immediate 用于进入编辑态等必须立刻收回的场景。 */
function hideContentTooltip(immediate = false): void {
  clearTooltipEnterTimer()
  clearTooltipLeaveTimer()
  if (!hoveredContent.value) return
  if (immediate) {
    hoveredContent.value = ''
    return
  }
  tooltipLeaveTimer = setTimeout(() => {
    tooltipLeaveTimer = null
    hoveredContent.value = ''
  }, TOOLTIP_LEAVE_DELAY)
}

onBeforeUnmount(() => {
  clearTooltipEnterTimer()
  clearTooltipLeaveTimer()
})
/** 清空确认态：先点垃圾桶按钮，再点「确认清空」才真正删除 */
const confirming = ref(false)
const clearing = ref(false)
/** 单条删除确认态：当前处于行内确认态的记忆 id，同一时间最多一条 */
const deletingId = ref<string | null>(null)
const removing = ref(false)
/** 单条编辑态：当前处于行内编辑态的记忆 id，同一时间最多一条 */
const editingId = ref<string | null>(null)
const editDraft = ref('')
const editKind = ref<MemoryKind>('preference')
const saving = ref(false)
const editField = ref<HTMLTextAreaElement | null>(null)

const visibleItems = computed(() =>
    filter.value === 'all' ? items.value : items.value.filter((item) => item.kind === filter.value),
)
const counts = computed(() => {
  const result: Record<MemoryKind, number> = {preference: 0, reference: 0}
  for (const item of items.value) result[item.kind] += 1
  return result
})
/** silent 用于编辑落库后的静默重取：不切 loading，避免列表整块闪成占位文案。 */
async function load(silent = false): Promise<void> {
  if (!silent) loading.value = true
  error.value = ''
  try {
    items.value = await window.parallax.memory.list()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

function requestClear(): void {
  editingId.value = null
  deletingId.value = null
  confirming.value = true
}

async function clearAll(): Promise<void> {
  if (clearing.value) return
  clearing.value = true
  try {
    await window.parallax.memory.clear()
    items.value = []
    filter.value = 'all'
    confirming.value = false
    deletingId.value = null
    showToast('已清空全部记忆')
    emit('cleared')
  } catch (err) {
    showToast(`清空失败：${err instanceof Error ? err.message : String(err)}`, 'error')
  } finally {
    clearing.value = false
  }
}

function requestRemove(id: string): void {
  confirming.value = false
  editingId.value = null
  deletingId.value = id
}

async function removeItem(id: string): Promise<void> {
  if (removing.value) return
  removing.value = true
  try {
    await window.parallax.memory.remove(id)
    items.value = items.value.filter((item) => item.id !== id)
    if (deletingId.value === id) deletingId.value = null
    showToast('已删除该条记忆')
  } catch (err) {
    showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error')
  } finally {
    removing.value = false
  }
}

/* ---- 行内编辑 ---- */

function requestEdit(item: MemoryItem): void {
  if (editingId.value === item.id) return
  hideContentTooltip(true)
  confirming.value = false
  deletingId.value = null
  editingId.value = item.id
  editDraft.value = item.content
  editKind.value = item.kind
  void nextTick(() => {
    const field = editField.value
    if (!field) return
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  })
}

function cancelEdit(): void {
  if (saving.value) return
  editingId.value = null
  editDraft.value = ''
}

/** 保存：内容必填；正文与分类都没改就直接退出编辑态，不落库。 */
async function saveEdit(item: MemoryItem): Promise<void> {
  if (saving.value) return
  const content = editDraft.value.trim()
  if (!content) {
    showToast('记忆内容不能为空', 'error')
    return
  }
  if (content === item.content && editKind.value === item.kind) {
    editingId.value = null
    editDraft.value = ''
    return
  }
  saving.value = true
  try {
    const updated = await window.parallax.memory.update(item.id, {content, kind: editKind.value})
    if (updated) showToast('已保存修改')
    else showToast('这条记忆已不存在，已刷新列表', 'error')
    editingId.value = null
    editDraft.value = ''
    await load(true)
  } catch (err) {
    showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error')
  } finally {
    saving.value = false
  }
}

onMounted(load)

function timeLabel(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'})
}
</script>

<template>
  <section class="memory-page">
    <header class="page-heading">
      <h2 class="agent-side-label-title">记忆</h2>
      <div class="memory-help">
        <button type="button" aria-label="记忆功能说明" aria-describedby="memory-help-text">?</button>
        <p id="memory-help-text" role="tooltip">偏好仅在明确要求记住时保存并注入上下文；长期资料由 Agent 按需查询。这里可以核对、修改或删除已保存的记忆。</p>
      </div>
    </header>

    <div v-if="confirming" class="memory-confirm" role="alert">
      <span>确定清空全部 {{ items.length }} 条记忆？此操作不可恢复。</span>
      <div class="memory-confirm-actions">
        <button class="danger" type="button" :disabled="clearing" @click="clearAll">
          {{ clearing ? '正在清空…' : '确认清空' }}
        </button>
        <button type="button" :disabled="clearing" @click="confirming = false">取消</button>
      </div>
    </div>

    <div class="memory-toolbar">
      <div class="memory-filters" role="tablist" aria-label="记忆分类">
        <button
            v-for="entry in FILTERS"
            :key="entry.key"
            type="button"
            role="tab"
            :aria-selected="filter === entry.key"
            :class="{ active: filter === entry.key }"
            @click="filter = entry.key"
        >
          {{ entry.label }}
          <span v-if="entry.key !== 'all' && counts[entry.key]" class="memory-count">{{ counts[entry.key] }}</span>
        </button>
      </div>
      <div class="memory-actions">
        <button class="memory-refresh" type="button" title="刷新记忆" aria-label="刷新记忆" @click="load()">
          <IconRefresh :size="15" :stroke-width="1.8" aria-hidden="true"/>
        </button>
        <button
            class="memory-clear"
            type="button"
            title="清空全部记忆"
            aria-label="清空全部记忆"
            :disabled="!items.length"
            @click="requestClear"
        >
          <IconTrash :size="15" :stroke-width="1.8" aria-hidden="true"/>
        </button>
      </div>
    </div>

    <p v-if="loading" class="page-empty">正在读取记忆…</p>
    <p v-else-if="error" class="page-empty">读取记忆失败：{{ error }}</p>
    <p v-else-if="!visibleItems.length" class="page-empty">
      {{ items.length ? '这个分类下还没有记忆' : '还没有长期记忆。对话归档后，重要事实会记在这里。' }}
    </p>
    <ul v-else class="memory-list">
      <li v-for="item in visibleItems" :key="item.id" class="memory-row">
        <div class="memory-row-meta">
          <span class="memory-kind" :class="item.kind">{{ KIND_LABELS[item.kind] }}</span>
          <time>{{ timeLabel(item.updatedAt) }}</time>
          <div v-if="editingId !== item.id" class="memory-item-actions">
            <button
                class="memory-item-edit"
                type="button"
                title="编辑这条记忆"
                aria-label="编辑这条记忆"
                @click="requestEdit(item)"
            >
              <IconPencil :size="14" :stroke-width="1.8" aria-hidden="true"/>
            </button>
            <button
                v-if="deletingId !== item.id"
                class="memory-item-remove"
                type="button"
                title="删除这条记忆"
                aria-label="删除这条记忆"
                @click="requestRemove(item.id)"
            >
              <IconTrash :size="14" :stroke-width="1.8" aria-hidden="true"/>
            </button>
          </div>
        </div>
        <p v-if="editingId !== item.id" class="memory-content"
           @mouseenter="showContentTooltip($event, item.content)" @mouseleave="hideContentTooltip()"
           @dblclick="requestEdit(item)">{{ item.content }}</p>
        <div v-if="editingId === item.id" class="memory-edit">
          <div class="memory-edit-kinds" role="radiogroup" aria-label="记忆分类">
            <button
                v-for="kind in KIND_OPTIONS"
                :key="kind"
                type="button"
                role="radio"
                :aria-checked="editKind === kind"
                :class="{ active: editKind === kind }"
                :disabled="saving"
                @click="editKind = kind"
            >
              {{ KIND_LABELS[kind] }}
            </button>
          </div>
          <textarea
              ref="editField"
              v-model="editDraft"
              class="memory-edit-field"
              rows="3"
              spellcheck="false"
              aria-label="记忆内容"
              placeholder="写下要记住的内容"
              :disabled="saving"
              @keydown.esc.prevent="cancelEdit"
              @keydown.ctrl.enter.prevent="saveEdit(item)"
              @keydown.meta.enter.prevent="saveEdit(item)"
          ></textarea>
          <div class="memory-edit-actions">
            <span class="memory-edit-hint">Ctrl + Enter 保存 · Esc 取消</span>
            <div class="memory-edit-buttons">
              <button class="primary" type="button" :disabled="saving" @click="saveEdit(item)">
                {{ saving ? '正在保存…' : '保存' }}
              </button>
              <button type="button" :disabled="saving" @click="cancelEdit">取消</button>
            </div>
          </div>
        </div>
        <div v-if="deletingId === item.id" class="memory-item-confirm" role="alert">
          <span>确定删除这条记忆？此操作不可恢复。</span>
          <div class="memory-confirm-actions">
            <button class="danger" type="button" :disabled="removing" @click="removeItem(item.id)">
              {{ removing ? '正在删除…' : '确认删除' }}
            </button>
            <button type="button" :disabled="removing" @click="deletingId = null">取消</button>
          </div>
        </div>
      </li>
    </ul>
    <Teleport to="body">
      <div v-if="hoveredContent" class="memory-content-tooltip" role="tooltip"
           @mouseenter="keepContentTooltip()" @mouseleave="hideContentTooltip()"
           :style="{ top: `${tooltipPosition.top}px`, left: `${tooltipPosition.left}px` }">{{ hoveredContent }}</div>
    </Teleport>
  </section>
</template>

<style scoped src="../components/panel-common.css"></style>

<style scoped>
.memory-page {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 4px;
  overflow: auto;
}
.page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--agent-rule);
}
.page-heading .agent-side-label-title {
  flex: 1;
  width: auto;
  margin: 0;
  padding-bottom: 0;
  border: 0;
  cursor: default;
}
.page-heading .agent-side-label-title:hover { background: transparent; }
.memory-help { position: relative; flex: none; }
.memory-help button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-control);
  color: var(--agent-faint);
  font-size: 12px;
}
.memory-help button:hover, .memory-help button:focus-visible {
  background: var(--agent-surface);
  color: var(--agent-ink);
}
.memory-help p {
  position: absolute;
  z-index: 2;
  top: 100%;
  right: 0;
  display: none;
  width: min(240px, 70vw);
  margin: 4px 0 0;
  padding: 9px 11px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--raised);
  box-shadow: var(--shadow-card);
  color: var(--ink2);
  font-size: 12px;
  line-height: 1.5;
}
.memory-help:hover p, .memory-help:focus-within p { display: block; }
.memory-refresh {
  display: grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-control);
  color: var(--ink2);
}
.memory-refresh:hover { background: var(--hover); color: var(--ink); }
.memory-actions {
  display: flex;
  flex: none;
  gap: 4px;
}
.memory-clear {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-control);
  color: var(--ink3);
}
.memory-clear:hover:not(:disabled) { background: var(--danger-soft); color: var(--danger); }
.memory-clear:disabled { opacity: 0.4; cursor: default; }
.memory-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
  padding: 10px 12px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-card);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}
.memory-confirm-actions {
  display: flex;
  gap: 6px;
}
.memory-confirm-actions button {
  padding: 4px 11px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink2);
  font-size: 12px;
  cursor: pointer;
}
.memory-confirm-actions button.danger {
  border-color: transparent;
  background: var(--danger);
  color: var(--on-danger);
  font-weight: 600;
}
.memory-confirm-actions button:disabled { opacity: 0.6; cursor: default; }
.memory-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.memory-filters {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.memory-filters button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 11px;
  border: 1px solid var(--line-soft);
  border-radius: 999px;
  background: transparent;
  color: var(--ink2);
  font-size: 12px;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}
.memory-filters button:hover { background: var(--hover); color: var(--ink); }
.memory-filters button.active {
  border-color: transparent;
  background: var(--accent-soft);
  color: var(--accent-deep);
}
.memory-count { color: var(--ink3); font-size: 11px; }
.memory-filters button.active .memory-count { color: var(--accent-deep); }
.page-empty { margin: 0; color: var(--ink3); font-size: 13px; }
.memory-list {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
.memory-row {
  min-width: 0;
  padding: 8px;
  border-bottom: 1px solid var(--agent-rule);
}
.memory-row:hover { background: var(--agent-surface); }
.memory-row-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 22px;
}
.memory-kind {
  flex: none;
  padding: 0 7px;
  border-radius: var(--radius-tag);
  font-size: 10px;
  line-height: 17px;
  font-weight: 600;
}
/* 分类用色块区分：偏好走成功绿，长期资料走信息蓝。 */
.memory-kind.preference { background: var(--ok-soft); color: var(--ok); }
.memory-kind.reference { background: var(--info-soft); color: var(--info); }
.memory-row-meta time {
  color: var(--ink3);
  font: 10px var(--font-code);
}
.memory-item-actions {
  display: flex;
  flex: none;
  gap: 2px;
  margin-left: auto;
}
.memory-item-edit,
.memory-item-remove {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-control);
  color: var(--ink3);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-standard);
}
.memory-row:hover .memory-item-edit,
.memory-row:hover .memory-item-remove,
.memory-item-edit:focus-visible,
.memory-item-remove:focus-visible { opacity: 1; }
.memory-item-edit:hover { background: var(--hover); color: var(--ink); }
.memory-item-remove:hover { background: var(--danger-soft); color: var(--danger); }
/* 行内编辑：分类 chips + 正文域 + 保存/取消 */
.memory-edit {
  display: grid;
  gap: 8px;
}
.memory-edit-kinds {
  display: flex;
  gap: 6px;
}
.memory-edit-kinds button {
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--ink2);
  font-size: 12px;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}
.memory-edit-kinds button:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
.memory-edit-kinds button.active {
  border-color: transparent;
  background: var(--accent-soft);
  color: var(--accent-deep);
}
.memory-edit-kinds button:disabled { opacity: 0.6; cursor: default; }
.memory-edit-field {
  width: 100%;
  min-height: 66px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
  resize: vertical;
}
.memory-edit-field::placeholder { color: var(--placeholder); }
.memory-edit-field:focus { border-color: var(--accent); }
.memory-edit-field:disabled { opacity: 0.7; }
.memory-edit-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.memory-edit-hint {
  color: var(--ink3);
  font-size: 11px;
}
.memory-edit-buttons {
  display: flex;
  gap: 6px;
}
.memory-edit-buttons button {
  padding: 4px 12px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink2);
  font-size: 12px;
  cursor: pointer;
}
.memory-edit-buttons button:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
.memory-edit-buttons button.primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-ink);
  font-weight: 600;
}
.memory-edit-buttons button.primary:hover:not(:disabled) { background: var(--accent-deep); color: var(--accent-ink); }
.memory-edit-buttons button:disabled { opacity: 0.6; cursor: default; }
.memory-item-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding: 7px 9px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-control);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}
.memory-content {
  margin: 3px 0 0;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.45;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.memory-content-tooltip {
  position: fixed;
  z-index: 2000;
  width: min(280px, calc(100vw - 16px));
  max-height: min(240px, 50vh);
  overflow: auto;
  padding: 9px 11px;
  border: 1px solid var(--tooltip-line);
  border-radius: var(--radius-control);
  background: var(--tooltip-bg);
  box-shadow: var(--shadow-pop);
  color: var(--tooltip-ink);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* 浮层固定深色底，全局选中的浅灰底会让浅色文字看不清；这里用半透明灰色底，保留原文字色。 */
.memory-content-tooltip::selection {
  background: var(--tooltip-selection);
  color: var(--tooltip-ink);
}
</style>
