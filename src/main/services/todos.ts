import { randomInt } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isTodoType, TODO_TYPE_DEFAULT } from '../../shared/types'
import type { TodoDraft, TodoItem } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'
import { timeValue } from '../storage/time'

/**
 * 待办事项：`~/.parallax/todo/todos.json`（JSON 数组，2 空格缩进），
 * 兼容旧版 `~/.parallax/parallax_todos.json`（首次读取时迁移）。
 *
 * 旧结构只有一段文本（存在 `title` 字段）：读取时迁到 `content`，标题留空；
 * 新增 `type`（类型）字段，未知值回退默认类型。
 *
 * 读取按 createdAt 倒序；所有写操作串行执行，避免多窗口并发覆盖。
 */

let queue: Promise<unknown> = Promise.resolve()

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation, operation)
  queue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function parseTodo(value: unknown): TodoItem | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const json = value as Record<string, unknown>
  const id = asString(json.id)
  if (!id) return null
  // 旧数据只有 title（即正文）：content 缺失时取 title 当正文，标题归空
  const rawContent = asString(json.content)
  const rawTitle = asString(json.title)
  const content = rawContent || rawTitle
  const title = rawContent ? rawTitle : ''
  return {
    id,
    title,
    content,
    type: isTodoType(json.type) ? json.type : TODO_TYPE_DEFAULT,
    completed: asBoolean(json.completed),
    important: asBoolean(json.important),
    createdAt: asString(json.createdAt) || new Date().toISOString(),
  }
}

function parseTodoList(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return []
  return value
    .map(parseTodo)
    .filter((todo): todo is TodoItem => todo !== null)
}

async function readTodoFile(file: string): Promise<TodoItem[]> {
  try {
    return parseTodoList(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return []
  }
}

async function writeTodos(todos: TodoItem[]): Promise<void> {
  await mkdir(dirname(PARALLAX_PATHS.todoFile), { recursive: true })
  await writeFile(PARALLAX_PATHS.todoFile, JSON.stringify(todos, null, 2), 'utf8')
}

/** 内部读取：处理 legacy 迁移，返回按 createdAt 倒序的列表。 */
async function loadTodosUnlocked(): Promise<TodoItem[]> {
  let exists = true
  try {
    await readFile(PARALLAX_PATHS.todoFile, 'utf8')
  } catch {
    exists = false
  }

  if (!exists) {
    let legacyExists = true
    try {
      await readFile(PARALLAX_PATHS.legacyTodoFile, 'utf8')
    } catch {
      legacyExists = false
    }
    if (!legacyExists) return []
    const legacy = await readTodoFile(PARALLAX_PATHS.legacyTodoFile)
    // 与 Flutter 一致：迁移后立即写入新文件（哪怕是空数组）
    await writeTodos(legacy)
  }

  const todos = await readTodoFile(PARALLAX_PATHS.todoFile)
  // Flutter 写本地时间、Electron 写 UTC，统一按时间值排序
  todos.sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
  return todos
}

function newTodoId(): string {
  return (BigInt(Date.now()) * 1000n + BigInt(randomInt(0, 1000))).toString()
}

export function loadTodos(): Promise<TodoItem[]> {
  return enqueue(loadTodosUnlocked)
}

export function loadOpenTodos(): Promise<TodoItem[]> {
  return enqueue(async () => (await loadTodosUnlocked()).filter((todo) => !todo.completed))
}

/** IPC 参数消毒：把任意输入收敛成合法的待办草稿（正文必填、类型回退默认）。 */
export function parseTodoDraft(value: unknown): TodoDraft {
  const json = value === null || typeof value !== 'object' || Array.isArray(value)
    ? {}
    : (value as Record<string, unknown>)
  return {
    title: asString(json.title).trim(),
    content: asString(json.content).trim(),
    type: isTodoType(json.type) ? json.type : TODO_TYPE_DEFAULT,
  }
}

export function addTodo(draft: TodoDraft, completed = false): Promise<TodoItem> {
  return enqueue(async () => {
    const todos = await loadTodosUnlocked()
    const item: TodoItem = {
      id: newTodoId(),
      ...draft,
      completed,
      important: false,
      createdAt: new Date().toISOString(),
    }
    todos.unshift(item)
    await writeTodos(todos)
    return item
  })
}

export function toggleTodo(id: string): Promise<void> {
  return enqueue(async () => {
    const todos = await loadTodosUnlocked()
    const index = todos.findIndex((todo) => todo.id === id)
    if (index === -1) return
    todos[index] = { ...todos[index], completed: !todos[index].completed }
    await writeTodos(todos)
  })
}

export function toggleTodoImportant(id: string): Promise<void> {
  return enqueue(async () => {
    const todos = await loadTodosUnlocked()
    const index = todos.findIndex((todo) => todo.id === id)
    if (index === -1) return
    todos[index] = { ...todos[index], important: !todos[index].important }
    await writeTodos(todos)
  })
}

export function updateTodo(id: string, patch: TodoDraft): Promise<void> {
  return enqueue(async () => {
    const todos = await loadTodosUnlocked()
    const index = todos.findIndex((todo) => todo.id === id)
    if (index === -1) return
    todos[index] = { ...todos[index], ...patch }
    await writeTodos(todos)
  })
}

export function removeTodo(id: string): Promise<void> {
  return enqueue(async () => {
    const todos = await loadTodosUnlocked()
    const next = todos.filter((todo) => todo.id !== id)
    if (next.length === todos.length) return
    await writeTodos(next)
  })
}
