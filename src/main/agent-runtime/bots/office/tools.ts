import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import type { BotToolDefinition } from '../../bot/types.js'
import { botAssetsRoot } from '../../services/bot-assets.js'

export const officeEnvironmentTool: BotToolDefinition = {
  name: 'office_environment',
  description: '仅在复杂操作需要手册或用户已同意安装依赖时，获取内置脚本、指南、依赖清单和独立环境路径。不检查环境，不是基础读写的前置步骤。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async execute(_args, ctx) {
    const root = join(botAssetsRoot(), 'office')
    const venv = join(ctx.bot.dataDir, 'venv')
    return {
      script: join(root, 'scripts', 'office.py'),
      guide: join(root, 'scripts', 'README.md'),
      requirements: join(root, 'scripts', 'requirements.txt'),
      venv, python: join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    }
  },
}

/** 按文件类型生成独立工具；仅复用进程执行和文件保护逻辑。 */
export function createDocumentTool(
  name: string,
  format: 'docx' | 'xlsx' | 'pptx',
  description: string,
  properties: Record<string, unknown>,
): BotToolDefinition {
  return {
    name,
    description: `${description} 无需先查环境或读手册。写入必须另存新文件，保留原件。成功后直接交付，不重复回读。缺少 Python 或依赖时先问用户是否安装，不自动安装。所有索引从 0 开始。`,
    parameters: {
      type: 'object', properties: {
        python: { type: 'string', description: '可选，Python 可执行文件的绝对路径；默认优先使用 Bot 独立环境，然后使用 PATH 中的 python。' },
        action: { type: 'string', enum: ['read', 'create', 'edit'] },
        path: { type: 'string', description: 'read/edit 的源文件绝对路径。' },
        output: { type: 'string', description: 'create/edit 的新文件绝对路径，不允许覆盖已有文件。' },
        ...properties,
      }, required: ['action'], additionalProperties: false,
    },
    async execute(args, ctx) {
      const allowed = new Set(['python', 'action', 'path', 'output', ...Object.keys(properties)])
      for (const key of Object.keys(args)) if (!allowed.has(key)) throw new Error(`${name} 不支持参数：${key}`)
      const { python: _python, ...input } = args
      const request: Record<string, unknown> = { ...input, format }
      if (!['read', 'create', 'edit'].includes(String(request.action))) throw new Error('action 必须为 read、create 或 edit')
      if (args.python !== undefined && (typeof args.python !== 'string' || !isAbsolute(args.python))) throw new Error('python 必须为可执行文件绝对路径')
      const venvPython = join(ctx.bot.dataDir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      const python = typeof args.python === 'string' ? args.python : existsSync(venvPython) ? venvPython : 'python'
      ctx.signal?.throwIfAborted()
      if (request.action !== 'read') {
        if (typeof request.output !== 'string' || !isAbsolute(request.output)) throw new Error('output 必须为绝对路径')
        if (existsSync(request.output)) throw new Error('输出文件已存在，请使用新文件名')
        await ctx.undo?.recordCreate(request.output)
        ctx.signal?.throwIfAborted()
      }
      return new Promise((resolve, reject) => {
        // 参数与正文分离，不经过 shell；中文输入输出固定使用 UTF-8。
        const child = spawn(python, ['-B', '-X', 'utf8', join(botAssetsRoot(), 'office', 'scripts', 'office.py')], {
          windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        })
        const chunks: Buffer[] = []
        const errors: Buffer[] = []
        let size = 0
        let failure: Error | undefined
        const stop = (error: Error) => { failure ??= error; child.kill() }
        const abort = () => stop(new Error('Office 处理已取消'))
        const timer = setTimeout(() => stop(new Error('Office 处理超时（120 秒）')), 120_000)
        ctx.signal?.addEventListener('abort', abort, { once: true })
        if (ctx.signal?.aborted) abort()
        const collect = (target: Buffer[], chunk: Buffer) => {
          size += chunk.length
          if (size > 512 * 1024) stop(new Error('输出超过 512KB，请缩小读取范围'))
          else target.push(chunk)
        }
        child.stdout.on('data', chunk => collect(chunks, Buffer.from(chunk)))
        child.stderr.on('data', chunk => collect(errors, Buffer.from(chunk)))
        const cleanup = () => { clearTimeout(timer); ctx.signal?.removeEventListener('abort', abort) }
        child.once('error', error => { cleanup(); reject(new Error(`无法启动 Python：${error.message}。请先询问用户是否安装 Python 3；未经同意不要安装或探测环境。`)) })
        child.once('close', code => {
          cleanup()
          if (failure) return reject(failure)
          const output = Buffer.concat(chunks).toString('utf8')
          try {
            const result = JSON.parse(output)
            if (code !== 0 || result.ok !== true) return reject(new Error(result.error || Buffer.concat(errors).toString('utf8') || `Python 退出码 ${code}`))
            resolve(result)
          } catch (error) { reject(error) }
        })
        child.stdin.on('error', () => { /* 启动失败或取消后的管道关闭由进程事件统一处理。 */ })
        child.stdin.end(JSON.stringify(request))
      })
    },
  }
}
