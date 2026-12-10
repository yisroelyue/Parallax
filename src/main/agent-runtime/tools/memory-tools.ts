import type { MemoryKind } from '../../../shared/types.js'
import { listMemories } from '../services/memory/memory-store.js'
import { forgetMemory, rememberMemory } from '../services/memory/memory-service.js'
import { appendSessionLog } from '../session-log.js'
import type { ToolRegistry } from './types.js'

const KINDS = ['preference', 'reference'] as const

function kindOf(value: unknown): MemoryKind {
  return KINDS.includes(value as MemoryKind) ? (value as MemoryKind) : 'reference'
}

export function registerMemoryTools(registry: ToolRegistry): void {
  registry.register({
    name: 'remember',
    lazy: true,
    summary: '保存一条长期记忆（仅偏好与长期资料）',
    description:
      'Save one durable memory for future sessions. Kinds: preference (only when the user explicitly asks to remember it), ' +
      'reference (passwords, accounts, paths, project structure and other long-term reference info). ' +
      'Do not save what was recently done or accomplished. ' +
      'Use it only when the information cannot be re-derived from code, files, or the current conversation; do not save transient task details, process narration, or guesses. ' +
      'Sensitive values such as passwords or tokens may be stored only when the user explicitly asks (stored locally as plain text). ' +
      'Near-duplicate content updates the existing memory automatically.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'One concise sentence in the user language.' },
        kind: { type: 'string', enum: [...KINDS] },
        supersedes: {
          type: 'string',
          description: 'Optional id of an existing memory this one clearly replaces.',
        },
      },
      required: ['content', 'kind'],
    },
    execute: async (args, ctx) => {
      const result = await rememberMemory({
        content: String(args.content ?? ''),
        kind: kindOf(args.kind),
        ...(typeof args.supersedes === 'string' && args.supersedes
          ? { supersedes: args.supersedes }
          : {}),
      })
      if (ctx.entity) {
        void appendSessionLog(ctx.entity, {
          kind: 'memory',
          message: `添加记忆：${String(args.content ?? '').slice(0, 120)}`,
          data: { action: result.action, id: result.item.id, kind: result.item.kind },
        })
      }
      return JSON.stringify(result)
    },
  })

  registry.register({
    name: 'forget',
    lazy: true,
    summary: '按 id 删除一条长期记忆',
    description: 'Permanently delete one memory by id. Use only when the user asks to forget it.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    execute: async (args, ctx) => {
      const id = String(args.id ?? '')
      if (!id) throw new Error('id 不能为空')
      await forgetMemory(id)
      if (ctx.entity) {
        void appendSessionLog(ctx.entity, {
          kind: 'memory',
          message: `删除记忆 ${id}`,
          data: { action: 'removed', id },
        })
      }
      return JSON.stringify({ removed: id })
    },
  })

  // 常驻工具：查询资料类记忆是高频动作，直接进请求的 tools 数组，不再走 load_tools 激活
  registry.register({
    name: 'list_memories',
    summary: '列出长期记忆（偏好已注入，资料需主动查）',
    description:
      'List active long-term memories, newest first. ' +
      'Preference memories are already injected into the context; reference memories (passwords, accounts, paths, project structure) are not. ' +
      'List them when the user asks about something not present in the current context instead of asking the user to repeat it. ' +
      'Optional kind filter; near-duplicate memories are already merged.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...KINDS] },
      },
    },
    execute: async (args) => {
      const kind = args.kind ? kindOf(args.kind) : undefined
      const items = await listMemories(kind)
      return JSON.stringify(items.slice(0, 200))
    },
  })
}
