import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BotModule, BotBackgroundHandle, BotBackgroundSetup } from '../bot/types.js'
import { loadBotModules } from './bot-loader.js'
import { botAssetsRoot } from './bot-assets.js'
import { userBotDir, userBotDataDir } from '../../storage/paths.js'
import { readTextStrict } from '../../storage/json-store.js'
import { logError, logInfo } from '../../services/logs.js'
import { listBotTasks } from '../../storage/session-store.js'

interface BackgroundSource {
  revision: string | BotBackgroundSetup
  load(): Promise<BotBackgroundSetup>
}

/** 内置默认脚本首次复制到用户目录；之后直接编辑该文件即可热重载。 */
async function sourceFor(module: BotModule): Promise<BackgroundSource | null> {
  const { definition: bot } = module
  const directory = userBotDir(bot.id)
  let js = await readTextStrict(join(directory, 'background.js'))
  const mjs = await readTextStrict(join(directory, 'background.mjs'))
  if (js === null && mjs === null && bot.source === 'builtin') {
    const seed = await readTextStrict(join(botAssetsRoot(), bot.id, 'background.js'))
    if (seed !== null) {
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'background.js'), seed, { encoding: 'utf8', flag: 'wx' }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
      js = await readFile(join(directory, 'background.js'), 'utf8')
    }
  }
  if (js !== null && mjs !== null) throw new Error('background.js 与 background.mjs 不能同时存在')
  if (js === null && mjs === null) {
    if (module.setup && (bot.taskType !== 'persistent' || module.createCli)) throw new Error('后台入口仅支持普通持续性 Bot')
    return module.setup ? { revision: module.setup, load: async () => module.setup! } : null
  }
  if (bot.taskType !== 'persistent' || module.createCli) throw new Error('后台脚本仅支持普通持续性 Bot')
  const extension = mjs !== null ? 'mjs' : 'js'
  const source = mjs ?? js!
  const hash = createHash('sha256').update(extension).update(source).digest('hex').slice(0, 16)
  return {
    revision: hash,
    async load() {
      const file = join(directory, `.background-${hash}.${extension}`)
      await writeFile(file, source, { encoding: 'utf8', flag: 'wx' }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
      const loaded = await import(/* @vite-ignore */ pathToFileURL(file).href)
      const exported = loaded.default ?? loaded
      if (typeof exported.setup !== 'function') throw new Error('后台脚本必须导出 setup(ctx)')
      return exported.setup as BotBackgroundSetup
    },
  }
}

interface Instance {
  revision: BackgroundSource['revision']
  controller: AbortController
  timers: Set<ReturnType<typeof setInterval>>
  pending: Set<Promise<unknown>>
  handle?: BotBackgroundHandle
}

const hosts = new Set<BotBackgroundHost>()

/** 删除定义目录前先停止后台，防止脚本继续写入已删除目录。 */
export async function stopBotBackgrounds(botId: string): Promise<() => void> {
  const current = [...hosts]
  await Promise.all(current.map(host => host.stopBot(botId)))
  // 删除结束后释放临时屏蔽；删除失败可恢复，随后重新创建同 id 也不会被永久屏蔽。
  return () => { for (const host of current) host.resumeBot(botId) }
}

/** 通用后台宿主只管理生命周期，不解释脚本中的定时或其他业务规则。 */
export class BotBackgroundHost {
  private readonly instances = new Map<string, Instance>()
  private readonly suppressed = new Set<string>()
  private readonly failures = new Map<string, string>()
  private timer?: ReturnType<typeof setInterval>
  private disposed = false
  private chain: Promise<void> = Promise.resolve()

  constructor(private readonly options: {
    send: (botId: string, input: { taskId: string; message: string; signal: AbortSignal }) => Promise<{
      status: 'completed' | 'failed' | 'cancelled'; content: string
    }>
    catalog?: () => Promise<BotModule[]>
    reportError?: (botId: string, error: unknown) => void
  }) {}

  start(): void {
    if (this.timer || this.disposed) return
    hosts.add(this)
    void this.refresh()
    this.timer = setInterval(() => { void this.refresh() }, 1000)
    this.timer.unref()
  }

  /** 串行重载：旧实例退出后才允许新实例启动。 */
  refresh(): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.disposed) return
      const modules = await (this.options.catalog ?? loadBotModules)()
      const present = new Set(modules.map(module => module.definition.id))
      for (const id of this.suppressed) if (!present.has(id)) this.suppressed.delete(id)
      for (const id of this.instances.keys()) if (!present.has(id)) await this.stop(id)
      for (const module of modules) {
        if (this.disposed) break
        const id = module.definition.id
        if (this.suppressed.has(id)) continue
        try {
          const source = await sourceFor(module)
          const current = this.instances.get(id)
          if (source && current?.revision === source.revision) continue
          await this.stop(id)
          if (!source || this.disposed) continue
          const instance: Instance = { revision: source.revision, controller: new AbortController(), timers: new Set(), pending: new Set() }
          // 失败版本也占位，避免语法错误或 setup 失败每秒重复执行。
          this.instances.set(id, instance)
          try {
            const setup = await source.load()
            instance.controller.signal.throwIfAborted()
            const dataDir = userBotDataDir(id)
            await mkdir(dataDir, { recursive: true })
            instance.handle = (await setup({
              bot: { id, dataDir },
              signal: instance.controller.signal,
              listTasks: async () => {
                instance.controller.signal.throwIfAborted()
                return (await listBotTasks()).filter(task => task.botId === id)
              },
              send: async input => {
                instance.controller.signal.throwIfAborted()
                const signal = input.signal
                  ? AbortSignal.any([instance.controller.signal, input.signal])
                  : instance.controller.signal
                signal.throwIfAborted()
                const promise = this.options.send(id, { taskId: input.taskId, message: input.message, signal })
                instance.pending.add(promise)
                try { return await promise } finally { instance.pending.delete(promise) }
              },
              setInterval: (callback, milliseconds) => {
                instance.controller.signal.throwIfAborted()
                if (!Number.isFinite(milliseconds) || milliseconds < 10 || milliseconds > 2_147_483_647) {
                  throw new Error('后台轮询间隔必须为 10 到 2147483647 毫秒')
                }
                let busy = false
                const timer = setInterval(() => {
                  if (busy || instance.controller.signal.aborted) return
                  busy = true
                  const promise = Promise.resolve().then(() => {
                    instance.controller.signal.throwIfAborted()
                    return callback()
                  }).catch(error => {
                    if (!instance.controller.signal.aborted) this.error(id, error)
                  }).finally(() => { busy = false; instance.pending.delete(promise) })
                  instance.pending.add(promise)
                }, milliseconds)
                timer.unref()
                instance.timers.add(timer)
                return () => { clearInterval(timer); instance.timers.delete(timer) }
              },
              log: message => logInfo(`Bot ${id} 后台：${message}`),
            })) || undefined
            if (this.disposed) await this.stop(id)
            this.failures.delete(id)
          } catch (error) {
            await this.stop(id)
            this.instances.set(id, instance)
            throw error
          }
        } catch (error) {
          // setup 失败的版本保留占位；读取源文件失败则移除旧实例，修复后允许重新启动。
          if (!this.instances.get(id)?.controller.signal.aborted) await this.stop(id)
          this.error(id, error)
        }
      }
    }).catch(error => this.error('宿主', error))
    return this.chain
  }

  private error(id: string, error: unknown): void {
    const message = String(error)
    if (this.failures.get(id) === message) return
    this.failures.set(id, message)
    if (this.options.reportError) this.options.reportError(id, error)
    else logError(`Bot ${id} 后台失败`, { exception: error })
  }

  private async stop(id: string): Promise<void> {
    const instance = this.instances.get(id)
    if (!instance) return
    this.instances.delete(id)
    instance.controller.abort()
    for (const timer of instance.timers) clearInterval(timer)
    instance.timers.clear()
    const handle = instance.handle
    instance.handle = undefined
    try { await handle?.dispose() } catch (error) { this.error(id, error) }
    await Promise.allSettled([...instance.pending])
  }

  async stopBot(id: string): Promise<void> {
    this.suppressed.add(id)
    this.instances.get(id)?.controller.abort()
    await this.chain
    await this.stop(id)
  }

  resumeBot(id: string): void {
    this.suppressed.delete(id)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    hosts.delete(this)
    // 先中止信号，setup 若正在等待宿主调用也能及时退出。
    for (const instance of this.instances.values()) instance.controller.abort()
    await this.chain
    for (const id of this.instances.keys()) await this.stop(id)
  }
}
