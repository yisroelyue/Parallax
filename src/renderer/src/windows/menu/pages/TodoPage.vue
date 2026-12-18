<script setup lang="ts">
/**
 * 待办抽屉（仅渲染层）：
 * 新建与点击标题编辑在抽屉内切换表单（类型 + 标题 + 正文）；
 * 标题可留空，展示时用正文前几字兜底（见 todoDisplayTitle）。
 * 结构：固定页头（待办事项 + 新增按钮）→ 待处理 / 已完成 Tab → 列表区滚动。
 * 待处理内分「重要 / 常规」两个分组，每组是一个圆角卡片容器；
 * 单行 = 圆形勾选框 | 类型图标 | 单行标题 | 星标 | 删除。
 * 已完成沿用「最多直接显示 10 条，其余折成汇总行」。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { TodoItem, TodoType } from '@shared/types'
import { TODO_TYPE_DEFAULT } from '@shared/types'
import { todoStore } from '../../../services/todos'
import { TODO_TYPE_META, TODO_TYPE_OPTIONS } from '../../../services/todo-type-meta'
import {
  IconDesignCheck,
  IconDesignEnter,
  IconDesignPlus,
  IconDesignStar,
  IconDesignTrash,
} from '../../../services/todo-icons'

/** 已完成展开时最多直接显示的条数，超出折成「还有 N 条已完成」 */
const DONE_PREVIEW = 10

/* ---- 类型 → 图标 / 文案展示映射在 services/todo-type-meta.ts ---- */

/* ---- 分组：store 已按 createdAt 倒序，这里只做过滤 ---- */

const importantItems = computed(() => todoStore.state.items.filter((item) => item.important && !item.completed))
const openItems = computed(() => todoStore.state.items.filter((item) => !item.important && !item.completed))
const doneItems = computed(() => todoStore.state.items.filter((item) => item.completed))

/** 待处理 Tab 的两个分组：空分组直接不渲染 */
type PendingGroupKey = 'important' | 'regular'

interface PendingGroup {
  key: PendingGroupKey
  label: string
  /** 标题左侧是否带圆点（「重要」带，取 --run 橘色） */
  dot: boolean
  items: TodoItem[]
}

const pendingGroups = computed<PendingGroup[]>(() => {
  const groups: PendingGroup[] = [
    { key: 'important', label: '重要', dot: true, items: importantItems.value },
    { key: 'regular', label: '常规', dot: false, items: openItems.value },
  ]
  return groups.filter((group) => group.items.length > 0)
})

const pendingCount = computed(() => importantItems.value.length + openItems.value.length)

/* ---- Tab：待处理（默认）/ 已完成 ---- */

type TodoTab = 'open' | 'done'

const activeTab = ref<TodoTab>('open')

/** 当前 Tab 的空态文案；全局无数据时沿用原来的「还没有待办」 */
const emptyText = computed(() => {
  if (!todoStore.state.items.length) return '还没有待办'
  return activeTab.value === 'open' ? '没有待处理事项' : '还没有已完成的事项'
})

const doneShowAll = ref(false)
const doneVisible = computed(() => (doneShowAll.value ? doneItems.value : doneItems.value.slice(0, DONE_PREVIEW)))
const doneHiddenCount = computed(() =>
  doneShowAll.value ? 0 : Math.max(0, doneItems.value.length - DONE_PREVIEW),
)

/* ---- 新建 / 编辑表单（editingId 为空即新建） ---- */

const editingId = ref<string | null>(null)
const draftTitle = ref('')
const draftContent = ref('')
const draftType = ref<TodoType>(TODO_TYPE_DEFAULT)
/** 新建态的重要标记（编辑态直接 toggleImportant，不走这里） */
const draftImportant = ref(false)

const editorOpen = ref(false)
const titleInput = ref<HTMLInputElement | null>(null)
const contentInput = ref<HTMLTextAreaElement | null>(null)

/** 正文从 200px 起随内容增高，编辑页负责滚动。 */
function resizeContent(): void {
  const input = contentInput.value
  if (!input) return
  input.style.height = 'auto'
  input.style.height = `${Math.max(200, input.scrollHeight + input.offsetHeight - input.clientHeight)}px`
}
watch([draftContent, editorOpen], () => { void nextTick(resizeContent) })

const editingItem = computed(() => todoStore.state.items.find((item) => item.id === editingId.value) ?? null)

/** 打开表单并聚焦：新建聚焦正文（必填），编辑聚焦标题。 */
function showEditor(focus: 'title' | 'content' = 'title'): void {
  editorOpen.value = true
  void nextTick(() => (focus === 'content' ? contentInput.value : titleInput.value)?.focus())
}

function closeEditor(): void {
  editorOpen.value = false
}

function openCreate(): void {
  editingId.value = null
  draftTitle.value = ''
  draftContent.value = ''
  draftType.value = TODO_TYPE_DEFAULT
  draftImportant.value = false
  showEditor('content')
}

function startEditing(item: TodoItem): void {
  editingId.value = item.id
  draftTitle.value = item.title
  draftContent.value = item.content
  draftType.value = item.type
  draftImportant.value = item.important
  showEditor()
}

/** 在 textarea 光标处插入换行并同步 v-model（直接改 value 不会产生 input 事件）。 */
function insertNewlineAtCaret(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  el.value = `${el.value.slice(0, start)}\n${el.value.slice(end)}`
  const caret = start + 1
  el.selectionStart = caret
  el.selectionEnd = caret
  draftContent.value = el.value
}

/**
 * 正文支持多行：Enter 保存（复用 commitDraft）、Ctrl/Cmd+Enter 换行，Shift+Enter 同样换行。
 * 注意 Ctrl/Cmd+Enter 必须自己插换行：Chromium 的 textarea 只对「无修饰」或 Shift/Alt+Enter
 * 执行插换行默认行为，带 Ctrl 的回车会被吞掉，放行默认行为等于没反应。
 * 输入法组字过程的回车一律不触发（isComposing），避免选词确认时误保存。
 */
function contentKeydown(event: KeyboardEvent): void {
  // 数字键盘回车与主键盘回车同等处理；输入法组字中的回车直接放行
  const isEnter = event.key === 'Enter' || event.key === 'NumpadEnter'
  if (!isEnter || event.isComposing) return
  // Ctrl/Cmd+Enter：手动插换行，避免「放行默认行为却没反应」
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    if (contentInput.value) insertNewlineAtCaret(contentInput.value)
    return
  }
  // Shift/Alt+Enter 交给 textarea 默认插换行
  if (event.shiftKey || event.altKey) return
  // 普通 Enter 保存；正文为空时 commitDraft 直接返回，不关闭编辑器也不丢已输入内容
  event.preventDefault()
  commitDraft()
}

/** 正文必填（标题可空）；与原值有差异才落库。 */
function commitDraft(): void {
  const content = draftContent.value.trim()
  if (!content) return
  const patch = { title: draftTitle.value.trim(), content, type: draftType.value }
  const id = editingId.value
  const original = todoStore.state.items.find((item) => item.id === id)
  editingId.value = null
  closeEditor()
  if (!id) {
    void todoStore.add(patch, draftImportant.value)
    return
  }
  const changed =
    !!original &&
    (original.title !== patch.title || original.content !== patch.content || original.type !== patch.type)
  if (original && changed) void todoStore.update(id, patch)
}

function cancelDraft(): void {
  editingId.value = null
  closeEditor()
}

function removeEditingItem(): void {
  const id = editingId.value
  if (!id) return
  editingId.value = null
  closeEditor()
  void todoStore.remove(id)
}

/* ---- 展示辅助 ---- */

/** 创建时间的极简表述：今天 / 昨天 / MM-DD（跨年补年份）。 */
function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000)
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return date.getFullYear() === now.getFullYear()
    ? `${month}-${day}`
    : `${date.getFullYear()}-${month}-${day}`
}

onMounted(() => {
  void todoStore.load()
})
</script>

<template>
  <section class="todo-page" :class="{ 'editing-page': editorOpen }">
    <template v-if="!editorOpen">
      <!-- 固定页头：只有列表区滚动，页头与 Tab 栏不动 -->
      <header class="head">
        <h1>待办事项</h1>
        <button type="button" class="todo-add" aria-label="新增待办" @click="openCreate">
          <IconDesignPlus :size="16" :stroke-width="1.6"/>
        </button>
      </header>

      <div class="tabs" role="tablist" aria-label="待办分类">
        <button
          type="button"
          class="tab"
          :class="{ active: activeTab === 'open' }"
          role="tab"
          :aria-selected="activeTab === 'open'"
          @click="activeTab = 'open'"
        >
          待处理
        </button>
        <button
          type="button"
          class="tab"
          :class="{ active: activeTab === 'done' }"
          role="tab"
          :aria-selected="activeTab === 'done'"
          @click="activeTab = 'done'"
        >
          已完成
        </button>
      </div>

      <div class="todo-scroll" role="tabpanel">
        <!-- 待处理：重要 / 常规 两个可折叠分组 -->
        <template v-if="activeTab === 'open'">
          <p v-if="!pendingCount" class="empty">{{ emptyText }}</p>
          <div v-for="group in pendingGroups" :key="group.key" class="group">
            <div class="group-head">
              <span v-if="group.dot" class="group-dot" aria-hidden="true"></span>
              <span class="group-label">{{ group.label }}</span>
            </div>

            <ul class="card">
              <li v-for="item in group.items" :key="item.id" class="row">
                <button
                  type="button"
                  class="checkbox"
                  :class="{ checked: item.completed }"
                  :aria-label="item.completed ? '恢复为未完成' : '标记完成'"
                  @click="todoStore.toggle(item.id)"
                >
                  <span class="ring">
                    <IconDesignCheck class="ck" :size="9" :stroke-width="2" aria-hidden="true" />
                  </span>
                </button>
                <div class="row-body">
                  <span class="type-icon" :title="TODO_TYPE_META[item.type].label" aria-hidden="true">
                    <component :is="TODO_TYPE_META[item.type].icon" :size="14" :stroke-width="1.3" />
                  </span>
                  <button
                    type="button"
                    class="content"
                    :class="{ done: item.completed }"
                    :aria-label="`编辑待办：${todoStore.todoDisplayTitle(item)}`"
                    @click="startEditing(item)"
                  >
                    <span class="content-title">{{ todoStore.todoDisplayTitle(item) }}</span>
                  </button>
                </div>
                <span class="time" :title="item.createdAt">{{ formatTime(item.createdAt) }}</span>
                <div class="actions">
                  <button
                    type="button"
                    class="action star"
                    :class="{ on: item.important }"
                    :aria-label="item.important ? '取消重要' : '标为重要'"
                    @click="todoStore.toggleImportant(item.id)"
                  >
                    <IconDesignStar :size="15" :stroke-width="1.3" :filled="item.important" />
                  </button>
                  <button type="button" class="action del" aria-label="删除待办" @click="todoStore.remove(item.id)">
                    <IconDesignTrash :size="15" :stroke-width="1.3" />
                  </button>
                </div>
              </li>
            </ul>
          </div>
        </template>

        <!-- 已完成：同样的卡片容器，点勾选框即可恢复为未完成 -->
        <template v-else>
          <p v-if="!doneItems.length" class="empty">{{ emptyText }}</p>
          <div v-if="doneItems.length" class="group">
            <ul class="card">
              <li v-for="item in doneVisible" :key="item.id" class="row">
                <button
                  type="button"
                  class="checkbox"
                  :class="{ checked: item.completed }"
                  aria-label="恢复为未完成"
                  @click="todoStore.toggle(item.id)"
                >
                  <span class="ring">
                    <IconDesignCheck class="ck" :size="9" :stroke-width="2" aria-hidden="true" />
                  </span>
                </button>
                <div class="row-body">
                  <span class="type-icon" :title="TODO_TYPE_META[item.type].label" aria-hidden="true">
                    <component :is="TODO_TYPE_META[item.type].icon" :size="14" :stroke-width="1.3" />
                  </span>
                  <button
                    type="button"
                    class="content"
                    :class="{ done: item.completed }"
                    :aria-label="`编辑待办：${todoStore.todoDisplayTitle(item)}`"
                    @click="startEditing(item)"
                  >
                    <span class="content-title">{{ todoStore.todoDisplayTitle(item) }}</span>
                  </button>
                </div>
                <span class="time" :title="item.createdAt">{{ formatTime(item.createdAt) }}</span>
                <div class="actions">
                  <button
                    type="button"
                    class="action star"
                    :class="{ on: item.important }"
                    :aria-label="item.important ? '取消重要' : '标为重要'"
                    @click="todoStore.toggleImportant(item.id)"
                  >
                    <IconDesignStar :size="15" :stroke-width="1.3" :filled="item.important" />
                  </button>
                  <button type="button" class="action del" aria-label="删除待办" @click="todoStore.remove(item.id)">
                    <IconDesignTrash :size="15" :stroke-width="1.3" />
                  </button>
                </div>
              </li>
            </ul>

            <button
              v-if="doneItems.length > DONE_PREVIEW"
              type="button"
              class="more"
              @click="doneShowAll = !doneShowAll"
            >
              {{ doneShowAll ? '收起' : `还有 ${doneHiddenCount} 条已完成` }}
            </button>
          </div>
        </template>
      </div>
    </template>

    <div
      v-if="editorOpen"
      class="edit-dialog"
      :aria-label="editingItem ? '编辑待办' : '新增待办'"
      @keydown.esc.stop.prevent="cancelDraft"
    >
      <form class="edit-form" @submit.prevent="commitDraft">
        <div class="type-picker" role="radiogroup" aria-label="待办类型">
          <button
            v-for="option in TODO_TYPE_OPTIONS"
            :key="option.key"
            type="button"
            class="type-chip"
            :class="{ active: draftType === option.key }"
            role="radio"
            :aria-checked="draftType === option.key"
            @click="draftType = option.key"
          >
            <component :is="option.icon" class="type-glyph" :size="14" :stroke-width="1.3" aria-hidden="true" />
            <span>{{ option.label }}</span>
          </button>
        </div>
        <!-- 标题输入：Enter 触发表单 submit 即保存，与正文 Enter 保存的语义一致 -->
        <input
          ref="titleInput"
          v-model="draftTitle"
          class="title-field"
          type="text"
          placeholder="标题"
          aria-label="待办标题"
          maxlength="60"
          spellcheck="false"
        />
        <textarea
          ref="contentInput"
          v-model="draftContent"
          class="edit-field"
          placeholder="正文（Enter 保存，Ctrl+Enter 换行）"
          aria-label="待办正文"
          spellcheck="false"
          autocorrect="off"
          @keydown="contentKeydown"
        ></textarea>
        <div class="edit-actions">
          <div class="actions">
            <!-- 编辑态：完成 / 重要 / 删除即时生效；新建态：重要随表单提交 -->
            <template v-if="editingItem">
              <button
                type="button"
                class="action check"
                :class="{ done: editingItem.completed }"
                :aria-label="editingItem.completed ? '恢复为未完成' : '标记完成'"
                @click="todoStore.toggle(editingItem.id)"
              >
                <IconDesignEnter v-if="editingItem.completed" :size="19" :stroke-width="1.3" />
                <IconDesignCheck v-else :size="19" :stroke-width="1.3" />
              </button>
              <button
                type="button"
                class="action star"
                :class="{ on: editingItem.important }"
                :aria-label="editingItem.important ? '取消重要' : '标为重要'"
                @click="todoStore.toggleImportant(editingItem.id)"
              >
                <IconDesignStar :size="18" :stroke-width="1.3" :filled="editingItem.important" />
              </button>
              <button type="button" class="action del" aria-label="删除待办" @click="removeEditingItem">
                <IconDesignTrash :size="18" :stroke-width="1.3" />
              </button>
            </template>
            <button
              v-else
              type="button"
              class="action star"
              :class="{ on: draftImportant }"
              :aria-label="draftImportant ? '取消重要' : '标为重要'"
              @click="draftImportant = !draftImportant"
            >
              <IconDesignStar :size="18" :stroke-width="1.3" :filled="draftImportant" />
            </button>
          </div>
          <div class="edit-buttons">
            <button type="button" class="edit-cancel" @click="cancelDraft">取消</button>
            <button type="submit" class="edit-save" :disabled="!draftContent.trim()">保存</button>
          </div>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.todo-page {
  /* 抽屉内横向留白：窄窗口逐级收窄，避免横向溢出 */
  --page-pad: 18px;
  /* 抽屉内纵向留白：内容不贴窗口上沿 / 下沿（滚动区仍在其内部正常滚动） */
  --page-pad-y: 14px;

  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  flex: 1;
  min-height: 0;
  padding: var(--page-pad-y) 0;
  overflow: hidden;
  /* 页面底色用浅灰下沉面（--sunken），分组卡片用 --raised 白底做浮起层次 */
  background: var(--sunken);
}
.editing-page {
  padding: 0;
  overflow-y: auto;
}
.editing-page .edit-dialog {
  display: block;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}

/* 页头：不随列表滚动 */
.head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  padding: 16px var(--page-pad) 12px;
  /* 浅灰底上 --line-soft 几乎不可见，分隔线用 --line 保持设计稿的一根细线 */
  border-bottom: 1px solid var(--line);
}
.head h1 {
  margin: 0;
  color: var(--heading);
  font-size: 22px;
  font-weight: 600;
}

.todo-add {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-control);
  color: var(--ink2);
  transition: color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard);
}
.todo-add:hover {
  background: var(--hover);
  color: var(--ink);
}

/* Tab 栏：固定不滚动，无整条分割线，选中项底部 2px 实线 + 加粗 */
.tabs {
  display: flex;
  flex: none;
  gap: 20px;
  padding: 0 var(--page-pad);
}
.tab {
  position: relative;
  height: 40px;
  padding: 0 2px;
  color: var(--ink3);
  font-size: 13px;
  transition: color var(--duration-fast) var(--ease-standard);
}
.tab:hover {
  color: var(--ink2);
}
.tab.active {
  color: var(--ink);
  font-weight: 600;
}
.tab.active::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  border-radius: 1px;
  background: var(--ink);
}

/* 列表区：唯一滚动容器 */
.todo-scroll {
  flex: 1 1 auto;
  min-height: 0;
  padding: 4px var(--page-pad) 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

/* 空态 */
.empty {
  margin: 24px 0;
  color: var(--ink3);
  font-size: 12px;
  text-align: center;
}

/* 分组 */
.group + .group {
  margin-top: 18px;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 14px 2px 8px;
  color: var(--ink2);
  font-size: 13px;
  text-align: left;
}
.group-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  /* 设计稿「重要」分组用橘色圆点（--run） */
  background: var(--run);
}
.group-label {
  font-size: 13px;
}

/* 分组卡片容器：一组一个白色圆角容器（浮在浅灰页面底上），行间细分隔线 */
.card {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  /* 卡片用设计稿的白底（--panel-card-bg），与页面的下沉灰 --sunken 拉开层次 */
  background: var(--panel-card-bg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.row {
  display: flex;
  align-items: center;
  /* 勾选列自带 28px 命中区，行内间距收到 4px 才与设计稿的视觉间距一致 */
  gap: 4px;
  min-height: 52px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line-soft);
  transition: background var(--duration-fast) var(--ease-standard);
}
.row:last-child {
  border-bottom: none;
}
.row:hover {
  background: var(--hover);
}

/* 勾选列：28px 命中区，内部是 16px 细描边空心圆（对齐设计稿 .check / .ring） */
.checkbox {
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
}
.ring {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--line);
  border-radius: 50%;
  background: transparent;
  transition: background var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard),
    transform 90ms var(--ease-standard);
}
/* 对勾：白字，未勾选时透明；hover 圆圈或已完成时浮现 */
.ck {
  color: var(--check-ink);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-standard);
}
.checkbox:hover .ring {
  border-color: var(--ok);
  background: var(--ok);
}
.checkbox:hover .ck {
  opacity: 1;
}
.checkbox:active .ring {
  transform: scale(0.92);
}
.checkbox:focus-visible {
  outline: none;
}
.checkbox:focus-visible .ring {
  outline: 2px solid var(--ok);
  outline-offset: 2px;
}
.checkbox.checked .ring {
  border-color: var(--done);
  background: var(--done);
}
.checkbox.checked .ck {
  opacity: 1;
}
.checkbox.checked:hover .ring {
  border-color: var(--ok);
  background: var(--ok);
}

/* 标题行：类型图标内联在标题左侧，间距 6px */
.row-body {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

/* 类型图标：与设计稿一致（14px、1.3 描边、--ink2、80% 不透明度），编辑页类型选择器同参数 */
.type-icon {
  flex: none;
  display: grid;
  place-items: center;
  color: var(--ink2);
  opacity: 0.8;
}

/* 标题列：单行省略，点击进入编辑 */
.content {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  text-align: left;
}
.content-title {
  display: block;
  overflow: hidden;
  color: var(--ink);
  font-size: 14px;
  line-height: 1.4;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.content:hover .content-title {
  color: var(--ink2);
}
.content.done .content-title {
  color: var(--ink3);
  text-decoration: line-through;
}

/* 时间列：保留逻辑，默认不显示 */
.time {
  display: none;
  flex: none;
  color: var(--ink3);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

/* 操作列：星标与删除常显但低调，hover 行时提亮 */
.actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}
.action {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink3);
  transition: color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard);
}
.row:hover .action {
  color: var(--ink2);
}
.action:hover {
  background: var(--hover);
  color: var(--ink);
}
/* 行内按钮使用比行 hover 底更深一档的底色，保证反馈可见 */
.row .action:hover {
  background: var(--line-soft);
  color: var(--ink);
}
/* 星标选中用 --accent，浅色主题下也保持可见 */
.star.on,
.row:hover .star.on {
  color: var(--accent);
}
.row .action.del:hover {
  background: var(--danger-soft);
  color: var(--danger);
}
/* 编辑表单里的完成按钮沿用原配色 */
.check {
  color: var(--done);
}
.check.done {
  color: var(--ink3);
}

/* 编辑表单里的操作按钮沿用原来的 30px 命中区 */
.edit-actions .action {
  width: 30px;
  height: 30px;
}

/* 抽屉内新建 / 编辑表单 */
.edit-dialog {
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--panel-card-bg);
  color: var(--ink);
  box-shadow: var(--shadow-pop);
}
.edit-form {
  display: grid;
  grid-template-rows: auto auto auto auto;
  align-content: start;
  gap: 12px;
  min-height: 100%;
  padding: 20px;
}

/* 类型选择 */
.type-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.type-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  font-size: 12px;
  transition: color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard),
    background var(--duration-fast) var(--ease-standard);
}
.type-chip:hover {
  background: var(--hover);
  color: var(--ink);
}
.type-chip.active {
  border-color: var(--line);
  background: var(--hover);
  color: var(--ink);
}
/* 编辑页类型图标与列表保持同一套观感 */
.type-glyph {
  opacity: 0.8;
}

/* 标题 / 正文输入 */
.title-field {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--panel-card-bg);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
}
.title-field:focus {
  border-color: var(--line);
}
.title-field::placeholder,
.edit-field::placeholder {
  color: var(--placeholder);
}
.edit-field {
  width: 100%;
  min-height: 200px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--panel-card-bg);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
  line-height: 1.6;
  overflow-y: hidden;
  overscroll-behavior: contain;
  resize: none;
}
.edit-field:focus {
  border-color: var(--line);
}

/* 弹窗底部操作 */
.edit-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.edit-buttons {
  display: flex;
  gap: 8px;
}
.edit-buttons button {
  min-width: 72px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--radius-control);
  font-size: 14px;
}
.edit-cancel {
  border: 1px solid var(--line);
  background: transparent;
  color: var(--ink2);
}
.edit-cancel:hover {
  background: var(--hover);
  color: var(--ink);
}
.edit-save {
  background: var(--done);
  color: var(--check-ink);
}
.edit-save:hover:not(:disabled) {
  background: var(--ok);
}
.edit-save:disabled {
  opacity: 0.45;
  cursor: default;
}

/* 已完成汇总行：低调文本行 */
.more {
  display: block;
  margin-top: 2px;
  padding: 8px 4px;
  color: var(--ink3);
  font-size: 12px;
  text-align: left;
}
.more:hover {
  color: var(--ink2);
}

@media (max-width: 900px) {
  .todo-page {
    --page-pad: 24px;
  }
}

@media (max-width: 620px) {
  .todo-page {
    --page-pad: 16px;
  }
}
</style>
