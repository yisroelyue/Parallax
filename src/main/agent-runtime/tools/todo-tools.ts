import { addTodo, loadTodos, removeTodo, toggleTodo, toggleTodoImportant, updateTodo } from '../../services/todos.js'
import { isTodoType, TODO_TYPE_DEFAULT, TODO_TYPES } from '../../../shared/types.js'
import type { TodoDraft } from '../../../shared/types.js'
import type { ToolRegistry } from './types.js'

/** 主 Agent 的待办读写工具，沿用面板的服务层。 */
export function registerTodoTools(registry: ToolRegistry): void {
  registry.register({
    name: 'list_todos',
    lazy: true,
    summary: '查看待办事项，可按完成状态筛选',
    description: 'List the user\'s todos with IDs. Defaults to open todos; set status to completed or all to include other items.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'completed', 'all'], description: 'List filter; default open.' },
      },
    },
    execute: async (args) => {
      const status = args.status ?? 'open'
      if (!['open', 'completed', 'all'].includes(String(status))) throw new Error('无效的待办筛选状态')
      const todos = await loadTodos()
      return JSON.stringify(todos.filter(todo => status === 'all' || todo.completed === (status === 'completed')))
    },
  })

  registry.register({
    name: 'edit_todo',
    lazy: true,
    userTurnOnly: true,
    summary: '新增、修改、设置状态或删除待办事项',
    description: 'Edit the user\'s todos. Use list_todos to get IDs before editing existing items. Omitted update fields keep their current values.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'update', 'set_completed', 'set_important', 'delete'] },
        id: { type: 'string', description: 'Existing todo ID for update, set_completed, set_important, or delete.' },
        title: { type: 'string' },
        content: { type: 'string' },
        // 类型枚举直接取 shared 的唯一来源，避免新增/改名后工具 schema 过期
        type: { type: 'string', enum: [...TODO_TYPES] },
        value: { type: 'boolean', description: 'Desired completed or important state.' },
      },
      required: ['action'],
    },
    execute: async (args) => {
      const action = args.action
      if (action === 'add') {
        if (typeof args.content !== 'string' || !args.content.trim()) throw new Error('新增待办需要非空正文 content')
        if (args.title !== undefined && typeof args.title !== 'string') throw new Error('title 必须是字符串')
        if (args.type !== undefined && !isTodoType(args.type)) throw new Error('无效的待办类型')
        const draft: TodoDraft = {
          title: (args.title ?? '') as string,
          content: args.content.trim(),
          type: isTodoType(args.type) ? args.type : TODO_TYPE_DEFAULT,
        }
        return JSON.stringify(await addTodo(draft))
      }

      if (!['update', 'set_completed', 'set_important', 'delete'].includes(String(action))) throw new Error('无效的待办操作')
      if (typeof args.id !== 'string' || !args.id) throw new Error('此操作需要待办 id')
      const current = (await loadTodos()).find(todo => todo.id === args.id)
      if (!current) throw new Error(`待办不存在：${args.id}`)

      if (action === 'update') {
        for (const field of ['title', 'content'] as const) {
          if (args[field] !== undefined && typeof args[field] !== 'string') throw new Error(`${field} 必须是字符串`)
        }
        if (args.type !== undefined && !isTodoType(args.type)) throw new Error('无效的待办类型')
        const draft: TodoDraft = {
          title: typeof args.title === 'string' ? args.title.trim() : current.title,
          content: typeof args.content === 'string' ? args.content.trim() : current.content,
          type: isTodoType(args.type) ? args.type : current.type,
        }
        if (!draft.content) throw new Error('待办正文不能为空')
        await updateTodo(current.id, draft)
        return JSON.stringify({ ...current, ...draft })
      }
      if (action === 'delete') {
        await removeTodo(current.id)
        return JSON.stringify({ deleted: true, id: current.id })
      }
      if (typeof args.value !== 'boolean') throw new Error('此操作需要布尔值 value')
      if (action === 'set_completed' && current.completed !== args.value) await toggleTodo(current.id)
      if (action === 'set_important' && current.important !== args.value) await toggleTodoImportant(current.id)
      return JSON.stringify({ ...current, [action === 'set_completed' ? 'completed' : 'important']: args.value })
    },
  })
}
