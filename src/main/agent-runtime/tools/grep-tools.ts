import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import type { ToolRegistry } from './types.js'

const MAX_BYTES = 16 * 1024 * 1024

function rgPath(): string {
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg'
  if (process.resourcesPath) {
    const bundled = join(process.resourcesPath, 'ripgrep', name)
    if (existsSync(bundled)) return bundled
  }
  const local = resolve('vendor/ripgrep', name)
  return existsSync(local) ? local : 'rg'
}

function nonnegative(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback
}

function text(value: unknown): string {
  const item = value as { text?: string; bytes?: string } | undefined
  return item?.text ?? (item?.bytes ? Buffer.from(item.bytes, 'base64').toString('utf8') : '')
}

/** ripgrep 输出 JSONL，统一解析为带绝对路径和行号的结果。 */
export function registerGrepTool(registry: ToolRegistry): void {
  registry.register({
    name: 'grep', lazy: true, summary: '搜索文件内容',
    description: '使用 ripgrep 搜索文件内容。优先于 execute_command 调用 rg/grep；返回带绝对文件路径和行号的结果。默认仅返回匹配文件路径。',
    parameters: { type: 'object', properties: {
      pattern: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string' },
      output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
      '-B': { type: 'number' }, '-A': { type: 'number' }, '-C': { type: 'number' }, context: { type: 'number' },
      '-n': { type: 'boolean' }, '-i': { type: 'boolean' }, '-o': { type: 'boolean' },
      type: { type: 'string' }, head_limit: { type: 'number' }, offset: { type: 'number' }, multiline: { type: 'boolean' },
    }, required: ['pattern'], additionalProperties: false },
    async execute(input, context) {
      const pattern = String(input.pattern ?? '')
      if (!pattern) throw new Error('搜索模式不能为空')
      const searchPath = input.path === undefined ? process.cwd() : String(input.path)
      if (!isAbsolute(searchPath)) throw new Error(`需要绝对搜索路径：${searchPath}`)
      const target = resolve(searchPath)
      await stat(target)
      const mode = input.output_mode ?? 'files_with_matches'
      if (!['content', 'files_with_matches', 'count'].includes(String(mode))) throw new Error('无效的 output_mode')
      const limit = nonnegative(input.head_limit, 250)
      const offset = nonnegative(input.offset, 0)
      const args = ['--no-config', '--color', 'never', '--json']
      if (input.glob !== undefined) args.push('--glob', String(input.glob))
      if (input.type !== undefined) args.push('--type', String(input.type))
      if (input['-i']) args.push('--ignore-case')
      if (input.multiline) args.push('--multiline', '--multiline-dotall')
      if (mode === 'content') {
        if (input['-o']) args.push('--only-matching')
        const both = nonnegative(input.context ?? input['-C'], 0)
        const before = nonnegative(input['-B'], both)
        const after = nonnegative(input['-A'], both)
        if (before) args.push('--before-context', String(Math.min(before, 100)))
        if (after) args.push('--after-context', String(Math.min(after, 100)))
      }
      args.push('--', pattern, target)
      const output = await new Promise<string>((done, fail) => {
        const child = spawn(rgPath(), args, { windowsHide: true })
        const chunks: Buffer[] = []
        const errors: Buffer[] = []
        let size = 0
        let overflow = false
        const abort = () => child.kill()
        context.signal?.addEventListener('abort', abort, { once: true })
        child.stdout.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_BYTES) { overflow = true; child.kill(); return }
          chunks.push(chunk)
        })
        child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
        child.on('error', fail)
        child.on('close', code => {
          context.signal?.removeEventListener('abort', abort)
          if (context.signal?.aborted) return fail(new Error('搜索已取消'))
          if (overflow) return fail(new Error('搜索结果超过 16 MB，请缩小范围'))
          if (code !== 0 && code !== 1) return fail(new Error(Buffer.concat(errors).toString('utf8') || `rg 退出码 ${code}`))
          done(Buffer.concat(chunks).toString('utf8'))
        })
      })
      const counts = new Map<string, number>()
      const lines: Array<{ path: string; line?: number; text: string; kind: 'match' | 'context' }> = []
      for (const row of output.split('\n')) {
        if (!row) continue
        const event = JSON.parse(row) as { type: string; data: { path?: unknown; line_number?: number; lines?: unknown } }
        if (event.type !== 'match' && event.type !== 'context') continue
        const path = resolve(text(event.data.path))
        if (event.type === 'match') counts.set(path, (counts.get(path) ?? 0) + 1)
        if (mode === 'content') lines.push({ path, ...(input['-n'] === false ? {} : { line: event.data.line_number }), text: text(event.data.lines).replace(/\r?\n$/, ''), kind: event.type })
      }
      const entries = mode === 'content' ? lines : mode === 'count'
        ? [...counts].map(([path, count]) => ({ path, count }))
        : [...counts.keys()].map(path => ({ path }))
      return { entries: entries.slice(offset, limit === 0 ? undefined : offset + limit), total: entries.length,
        truncated: limit !== 0 && entries.length > offset + limit }
    },
  })
}
