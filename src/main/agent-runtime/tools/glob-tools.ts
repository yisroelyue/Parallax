import { glob, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { ToolRegistry } from './types.js'

const MAX_RESULTS = 1000
const MAX_MATCHES = 20000

/** 按文件名模式查找文件；只向显式声明该工具的 Bot 暴露。 */
export function registerGlobTool(registry: ToolRegistry): void {
  registry.register({
    name: 'glob',
    description: '按 glob 模式查找文件（如 **/*.js、src/**/*.ts），返回按修改时间从新到旧排序的绝对路径；默认搜索当前工作目录，最多返回 1000 个文件。',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '用于匹配文件的 glob 模式' },
        path: { type: 'string', description: '搜索目录；省略时使用当前工作目录' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
    botOnly: true,
    async execute(args, context) {
      const pattern = String(args.pattern ?? '')
      if (!pattern.trim()) throw new Error('glob 模式不能为空')
      if (isAbsolute(pattern) || pattern.replaceAll('\\', '/').split('/').includes('..')) {
        throw new Error('glob 模式必须相对于搜索目录，且不能包含上级目录')
      }
      const directory = args.path === undefined ? process.cwd() : String(args.path)
      if (!isAbsolute(directory)) throw new Error(`需要绝对搜索目录：${directory}`)
      const base = resolve(directory)
      const info = await stat(base)
      if (!info.isDirectory()) throw new Error(`不是目录：${base}`)

      const matches: Array<{ path: string; mtimeMs: number }> = []
      let limited = false
      for await (const relative of glob(pattern, { cwd: base })) {
        context.signal?.throwIfAborted()
        if (matches.length >= MAX_MATCHES) { limited = true; break }
        const path = resolve(base, relative)
        const entry = await stat(path).catch(() => null)
        if (entry?.isFile()) matches.push({ path, mtimeMs: entry.mtimeMs })
      }
      matches.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
      return {
        paths: matches.slice(0, MAX_RESULTS).map(item => item.path),
        truncated: limited || matches.length > MAX_RESULTS,
      }
    },
  })
}
