/**
 * 待办共享状态：聊天里的待办卡片（/todo）、/do 命令与工作台共用一份数据。
 * 所有写操作后立即重拉，保证卡片与侧栏同步。
 */
import { reactive } from 'vue'
import type { TodoDraft, TodoItem } from '@shared/types'
import { TODO_TYPE_DEFAULT } from '@shared/types'

const state = reactive<{ items: TodoItem[] }>({ items: [] })

async function load(): Promise<void> {
  state.items = await window.parallax.todos.list().catch(() => [])
}

/** 添加待办；后端 add 无 important 参数，需要时先建再翻转，最后统一重拉。 */
async function add(draft: TodoDraft, important = false): Promise<void> {
  const item = await window.parallax.todos.add(draft)
  if (important) await window.parallax.todos.toggleImportant(item.id)
  await load()
}

/** 编辑保存：标题 / 正文 / 类型一次提交。 */
async function update(id: string, patch: TodoDraft): Promise<void> {
  await window.parallax.todos.update(id, patch)
  await load()
}

async function toggle(id: string): Promise<void> {
  await window.parallax.todos.toggle(id)
  await load()
}

async function toggleImportant(id: string): Promise<void> {
  await window.parallax.todos.toggleImportant(id)
  await load()
}

async function remove(id: string): Promise<void> {
  await window.parallax.todos.remove(id)
  await load()
}

/** 清除已完成：无批量 IPC，逐条删除后统一重拉。 */
async function clearCompleted(): Promise<void> {
  const targets = state.items.filter((item) => item.completed)
  for (const item of targets) await window.parallax.todos.remove(item.id)
  await load()
}

/* ---- 展示辅助（聊天卡片与工作台共用） ---- */

/** 标题兜底截取的正文长度。 */
const TITLE_FALLBACK_LENGTH = 30

/** 展示标题：未设置标题时取正文前几字（空白折叠、超长加省略号）。 */
function todoDisplayTitle(item: Pick<TodoItem, 'title' | 'content'>): string {
  if (item.title.trim()) return item.title
  const flattened = item.content.replace(/\s+/g, ' ').trim()
  if (flattened.length <= TITLE_FALLBACK_LENGTH) return flattened
  return `${flattened.slice(0, TITLE_FALLBACK_LENGTH)}…`
}

export const todoStore = {
  state,
  load,
  add,
  update,
  toggle,
  toggleImportant,
  remove,
  clearCompleted,
  todoDisplayTitle,
  TODO_TYPE_DEFAULT,
}
