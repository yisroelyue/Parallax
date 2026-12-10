<script setup lang="ts">
/**
 * 聊天流内的待办卡片：Flutter `_TodoChatCard` 的移植。
 * 头部标题 + 每页 8 条（勾选/点击改名/删除）+ 分页；
 * open 模式只列未完成，all 模式列全部。数据来自共享 todoStore。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import type { TodoItem } from '@shared/types'
import { todoStore } from '../../../services/todos'

const props = defineProps<{ mode: 'open' | 'all' }>()

const PAGE_SIZE = 8

/** 分页状态留在组件内：同位置组件复用（/todo ↔ /todo-all）不丢失 */
const page = ref(0)

const visible = computed(() =>
  props.mode === 'all'
    ? todoStore.state.items
    : todoStore.state.items.filter((item) => !item.completed),
)
const pageCount = computed(() => Math.ceil(visible.value.length / PAGE_SIZE))
const currentPage = computed(() =>
  pageCount.value === 0 ? 0 : Math.min(page.value, pageCount.value - 1),
)
const items = computed(() =>
  visible.value.slice(currentPage.value * PAGE_SIZE, currentPage.value * PAGE_SIZE + PAGE_SIZE),
)

/** 行内编辑态：只允许一行处于编辑中（行内只改正文，完整编辑去工作台弹窗） */
const editingId = ref<string | null>(null)
const draftTitle = ref('')
const editingInput = ref<HTMLInputElement | null>(null)

/** v-for 内的 ref 用函数式收集（只会有一行处于编辑态）。 */
function setEditingInput(el: unknown): void {
  editingInput.value = (el as HTMLInputElement | null) ?? null
}

function startEditing(item: TodoItem): void {
  editingId.value = item.id
  draftTitle.value = item.content
  void nextTick(() => editingInput.value?.focus())
}

function commitEditing(): void {
  const id = editingId.value
  if (!id) return
  const value = draftTitle.value.trim()
  const original = todoStore.state.items.find((item) => item.id === id)
  editingId.value = null
  if (value && original && value !== original.content)
    void todoStore.update(id, { title: original.title, content: value, type: original.type })
}

function cancelEditing(): void {
  editingId.value = null
}

function movePage(delta: number): void {
  const target = currentPage.value + delta
  if (target < 0 || target >= pageCount.value) return
  page.value = target
}

onMounted(() => {
  void todoStore.load()
})
</script>

<template>
  <section class="todo-card">
    <header class="todo-head">
      <span class="todo-icon" aria-hidden="true">☑</span>
      <strong>{{ mode === 'all' ? '全部待办' : '待办' }}</strong>
    </header>
    <div class="todo-body">
      <p v-if="!items.length" class="todo-empty">
        <span>{{ todoStore.state.items.length ? '都完成了' : '还没有待办' }}</span>
        <small>使用 /todo 内容添加一条待办</small>
      </p>
      <template v-else>
        <div v-for="item in items" :key="item.id" class="todo-row">
          <button
            type="button"
            class="todo-check"
            :class="{ done: item.completed }"
            :aria-label="item.completed ? '标记未完成' : '标记完成'"
            @click="todoStore.toggle(item.id)"
          >
            <span v-if="item.completed">✓</span>
          </button>
          <input
            v-if="editingId === item.id"
            :ref="setEditingInput"
            v-model="draftTitle"
            class="todo-edit"
            @keydown.enter.prevent="commitEditing"
            @keydown.esc.prevent="cancelEditing"
            @blur="commitEditing"
          />
          <button v-else type="button" class="todo-title" :class="{ done: item.completed }" @click="startEditing(item)">
            {{ todoStore.todoDisplayTitle(item) }}
          </button>
          <button type="button" class="todo-delete" aria-label="删除待办" @click="todoStore.remove(item.id)">×</button>
        </div>
      </template>
    </div>
    <footer v-if="pageCount > 1" class="todo-pager">
      <button type="button" :disabled="currentPage === 0" @click="movePage(-1)">‹</button>
      <span>{{ currentPage + 1 }} / {{ pageCount }}</span>
      <button type="button" :disabled="currentPage + 1 >= pageCount" @click="movePage(1)">›</button>
    </footer>
  </section>
</template>

<style scoped>
.todo-card {
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
}
.todo-head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  background: var(--bar-bg);
  color: var(--ink);
  font-size: 13px;
}
.todo-icon {
  color: var(--ink2);
  font-size: 14px;
}
.todo-head strong {
  font-weight: 500;
}
.todo-body {
  padding: 7px 9px;
}
.todo-empty {
  margin: 0;
  padding: 22px 0;
  text-align: center;
}
.todo-empty span {
  display: block;
  color: var(--ink3);
  font-size: 13px;
}
.todo-empty small {
  display: block;
  margin-top: 5px;
  color: var(--ink3);
  font-size: 11px;
}
.todo-row {
  display: flex;
  align-items: center;
  min-height: 36px;
}
.todo-check {
  flex: none;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin: 0 6px 0 5px;
  border: 1px solid var(--ink3);
  border-radius: 4px;
  background: transparent;
  color: var(--check-ink);
  font-size: 11px;
  line-height: 1;
}
.todo-check.done {
  border-color: var(--done);
  background: var(--done);
}
.todo-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  color: var(--ink);
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.todo-title.done {
  color: var(--ink3);
  text-decoration: line-through;
}
.todo-edit {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--info);
  border-radius: 6px;
  outline: none;
  background: var(--sunken);
  color: var(--ink);
  font-size: 13px;
}
.todo-delete {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-control);
  color: var(--ink3);
  font-size: 16px;
  line-height: 1;
}
.todo-delete:hover {
  background: var(--hover);
  color: var(--ink);
}
.todo-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  border-top: 1px solid var(--line-soft);
}
.todo-pager button {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-control);
  color: var(--ink2);
  font-size: 15px;
}
.todo-pager button:hover:not(:disabled) {
  background: var(--hover);
  color: var(--ink);
}
.todo-pager button:disabled {
  opacity: 0.35;
  cursor: default;
}
.todo-pager span {
  width: 70px;
  color: var(--ink3);
  font-size: 11px;
  text-align: center;
}
</style>
