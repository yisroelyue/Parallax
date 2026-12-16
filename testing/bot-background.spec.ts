/** 后台生命周期与资讯脚本的确定性检查；不访问真实用户数据、不调用外部模型。 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { after, before, beforeEach, test } from 'node:test'
import type { BotModule, BotBackgroundContext, BotBackgroundSetup, BotToolContext } from '../src/main/agent-runtime/bot/types'

let home: string
let runtime: typeof import('../src/main/agent-runtime/services/bot-background')
let news: BotModule

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'parallax-background-'))
  process.env.PARALLAX_TEST_HOME = home
  runtime = await import('../src/main/agent-runtime/services/bot-background')
  news = (await import('../src/main/agent-runtime/bots/news')).newsBotModule
})

beforeEach(async () => {
  await rm(join(home, 'bots'), { recursive: true, force: true })
})

after(async () => { await rm(home, { recursive: true, force: true }) })

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const until = Date.now() + 4000
  while (Date.now() < until) {
    if (await predicate()) return
    await delay(10)
  }
  throw new Error('等待后台脚本超时')
}

function moduleFor(id: string): BotModule {
  return { tools: [], definition: {
    id, source: 'user', taskType: 'persistent', agentVisible: true,
    name: id, tag: id, description: '后台测试', tools: [], maxSteps: 2, timeoutMs: 5000,
  } }
}

async function script(id: string, source: string, extension = 'js'): Promise<string> {
  const directory = join(home, 'bots', id)
  await mkdir(directory, { recursive: true })
  const file = join(directory, `background.${extension}`)
  await writeFile(file, source, 'utf8')
  return file
}

test('后台脚本热重载、损坏版本隔离、定时器清理与已停止上下文拒绝唤醒', async () => {
  const id = 'background-test'
  const events: string[] = []
  const errors: unknown[] = []
  const source = (version: string) => `exports.setup = ctx => {
    ctx.setInterval(() => ctx.send({ taskId: 'existing-task', message: '${version}' }), 10)
    return { dispose() { return ctx.send({ taskId: 'existing-task', message: '不应送出' }).catch(() => {}) } }
  }`
  const file = await script(id, source('第一版'))
  const host = new runtime.BotBackgroundHost({
    catalog: async () => [moduleFor(id)], reportError: (_id, error) => errors.push(error),
    send: async (botId, input) => {
      assert.equal(botId, id)
      assert.equal(input.taskId, 'existing-task')
      events.push(input.message)
      return { status: 'completed', content: '完成' }
    },
  })
  try {
    await host.refresh()
    await waitFor(() => events.includes('第一版'))
    await writeFile(file, source('第二版'), 'utf8')
    await host.refresh()
    const boundary = events.length
    await waitFor(() => events.slice(boundary).includes('第二版'))
    assert.ok(events.slice(boundary).every(event => event === '第二版'))
    await writeFile(file, 'exports.setup = (', 'utf8')
    await host.refresh()
    const stopped = events.length
    await host.refresh()
    await delay(35)
    assert.equal(events.length, stopped)
    assert.equal(errors.length, 1)
    await writeFile(file, source('第二版'), 'utf8')
    await host.refresh()
    await waitFor(() => events.length > stopped)
    await host.dispose()
    const disposed = events.length
    await delay(35)
    assert.equal(events.length, disposed)
    assert.ok(!events.includes('不应送出'))
  } finally { await host.dispose() }
})

test('ESM 文件自动检测变化；移除 Bot 后停止脚本', async () => {
  const id = 'esm-background'
  const events: string[] = []
  let catalog = [moduleFor(id)]
  const file = await script(id, `export function setup(ctx) {
    ctx.setInterval(() => ctx.send({ taskId: 'task', message: '旧版' }), 10)
  }`, 'mjs')
  const host = new runtime.BotBackgroundHost({
    catalog: async () => catalog,
    send: async (_id, input) => { events.push(input.message); return { status: 'completed', content: '' } },
  })
  try {
    host.start()
    await waitFor(() => events.includes('旧版'))
    await writeFile(file, `export function setup(ctx) {
      ctx.setInterval(() => ctx.send({ taskId: 'task', message: '新版' }), 10)
    }`, 'utf8')
    await waitFor(() => events.includes('新版'))
    catalog = []
    await host.refresh()
    const count = events.length
    await delay(35)
    assert.equal(events.length, count)
  } finally { await host.dispose() }
})

test('setup 失败清理已创建定时器，不反复启动失败版本，不影响其他 Bot', async () => {
  const bad = moduleFor('failed-background')
  const good = moduleFor('healthy-background')
  const errors: string[] = []
  const events: string[] = []
  await script(bad.definition.id, `exports.setup = ctx => {
    ctx.setInterval(() => ctx.send({ taskId: 'task', message: '不应执行' }), 10)
    throw new Error('启动失败')
  }`)
  good.setup = async ctx => { await ctx.send({ taskId: 'task', message: '正常启动' }) }
  const host = new runtime.BotBackgroundHost({
    catalog: async () => [bad, good], reportError: (id) => errors.push(id),
    send: async (_id, input) => { events.push(input.message); return { status: 'completed', content: '' } },
  })
  try {
    await host.refresh()
    await host.refresh()
    await delay(35)
    assert.deepEqual(events, ['正常启动'])
    assert.deepEqual(errors, [bad.definition.id])
  } finally { await host.dispose() }
})

test('删除 Bot 前中止后台并等待在途回调，防止重建目录', async () => {
  const module = moduleFor('delete-background')
  let started = false
  let aborted = false
  module.setup = ctx => {
    ctx.setInterval(async () => {
      started = true
      await ctx.send({ taskId: 'task', message: '等待中止' })
      aborted = ctx.signal.aborted
    }, 10)
  }
  const host = new runtime.BotBackgroundHost({
    catalog: async () => [module],
    send: async (_id, input) => {
      await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }))
      return { status: 'cancelled', content: '' }
    },
  })
  try {
    host.start()
    await waitFor(() => started)
    await runtime.stopBotBackgrounds(module.definition.id)
    assert.equal(aborted, true)
    await host.refresh()
  } finally { await host.dispose() }
})

function toolContext(taskId: string): BotToolContext {
  return {
    bot: { id: 'news', dataDir: join(home, 'bots', 'news', 'data') },
    entity: { kind: 'bot', id: 'news', taskId }, sessionId: `task:news:${taskId}`, requestId: 'test',
    callTool: async () => undefined,
  }
}

async function loadNewsSetup(clock: () => number): Promise<BotBackgroundSetup> {
  const exported: { setup?: BotBackgroundSetup } = {}
  const controlledDate = new Proxy(Date, {
    construct(target, args) { return Reflect.construct(target, args.length ? args : [clock()]) },
    get(target, key) { return key === 'now' ? clock : Reflect.get(target, key) },
  })
  runInNewContext(await readFile('src/main/agent-runtime/bots/news/background.js', 'utf8'), {
    exports: exported, require: createRequire(join(process.cwd(), 'package.json')), Date: controlledDate, AbortController,
  })
  assert.ok(exported.setup)
  return exported.setup
}

test('资讯配置支持部分更新、暂停恢复、Task 隔离与严格时间校验', async () => {
  const get = news.tools.find(tool => tool.name === 'get_news_subscription')!
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext('task-one')
  await assert.rejects(set.execute({ time: '24:00', topic: '科技' }, ctx), /HH:mm/)
  await assert.rejects(set.execute({ time: '08:00' }, ctx), /资讯主题/)
  await set.execute({ time: '08:00', topic: '科技' }, ctx)
  await set.execute({ time: '09:00' }, ctx)
  await set.execute({ enabled: false }, ctx)
  const result = await get.execute({}, ctx) as { subscription: { time: string; topic: string; enabled: boolean } }
  assert.equal(result.subscription.time, '09:00')
  assert.equal(result.subscription.topic, '科技')
  assert.equal(result.subscription.enabled, false)
  await set.execute({ enabled: true }, ctx)
  const other = await get.execute({}, toolContext('task-two')) as { subscription: unknown }
  assert.equal(other.subscription, null)
})

test('内置资讯后台首次复制默认脚本，保留用户修改并热重载', async () => {
  const events: string[] = []
  const host = new runtime.BotBackgroundHost({
    catalog: async () => [news],
    send: async (_id, input) => { events.push(input.message); return { status: 'completed', content: '' } },
  })
  try {
    await host.refresh()
    const file = join(home, 'bots', 'news', 'background.js')
    assert.equal(await readFile(file, 'utf8'), await readFile('src/main/agent-runtime/bots/news/background.js', 'utf8'))
    const edited = `exports.setup = async ctx => { await ctx.send({ taskId: 'task', message: '用户脚本' }) }`
    await writeFile(file, edited, 'utf8')
    await host.refresh()
    assert.deepEqual(events, ['用户脚本'])
    assert.equal(await readFile(file, 'utf8'), edited)
  } finally { await host.dispose() }
})

test('资讯后台到点只唤醒一次、跨重载去重、改时间和暂停不重启、删除 Task 清理配置', async () => {
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext('task-one')
  await set.execute({ time: '08:00', topic: '科技' }, ctx)
  let now = new Date(2030, 0, 5, 7, 59, 50).getTime()
  const setup = await loadNewsSetup(() => now)
  let tick: () => void | Promise<void> = () => undefined
  const events: string[] = []
  let present = true
  const background: BotBackgroundContext = {
    bot: ctx.bot, signal: new AbortController().signal,
    listTasks: async () => present ? [{ id: 'task-one', botId: 'news', title: '订阅', createdAt: 0 }] : [],
    setInterval(callback) { tick = callback; return () => undefined },
    log(message) { assert.fail(message) },
    send: async input => { events.push(input.message); return { status: 'completed', content: '已推送' } },
  }
  let handle = await setup(background)
  assert.equal(events.length, 0)
  now = new Date(2030, 0, 5, 8, 0, 5).getTime()
  await tick()
  await delay(20)
  await tick()
  assert.equal(events.length, 1)
  await handle?.dispose()
  handle = await setup(background)
  assert.equal(events.length, 1)
  await set.execute({ time: '09:00' }, ctx)
  await tick()
  assert.equal(events.length, 1)
  now = new Date(2030, 0, 5, 9, 0, 5).getTime()
  await tick()
  await delay(20)
  assert.equal(events.length, 2)
  await set.execute({ enabled: false }, ctx)
  now = new Date(2030, 0, 6, 9, 0, 5).getTime()
  await tick()
  assert.equal(events.length, 2)
  present = false
  await tick()
  await assert.rejects(readFile(join(ctx.bot.dataDir, 'subscriptions', 'task-one.json')), /ENOENT/)
  await handle?.dispose()
})

test('资讯错过时间不补发；更改配置会中止旧版本在途唤醒', async () => {
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext('task-one')
  await set.execute({ time: '08:00', topic: '科技' }, ctx)
  let now = new Date(2030, 0, 5, 8, 2).getTime()
  const setup = await loadNewsSetup(() => now)
  let tick: () => void | Promise<void> = () => undefined
  let runSignal: AbortSignal | undefined
  const signalForRun = (): AbortSignal | undefined => runSignal
  const handle = await setup({
    bot: ctx.bot, signal: new AbortController().signal,
    listTasks: async () => [{ id: 'task-one', botId: 'news', title: '订阅', createdAt: 0 }],
    setInterval(callback) { tick = callback; return () => undefined }, log: message => assert.fail(message),
    send: async input => {
      runSignal = input.signal
      await new Promise<void>(resolve => input.signal!.addEventListener('abort', () => resolve(), { once: true }))
      return { status: 'cancelled', content: '' }
    },
  })
  assert.equal(runSignal, undefined)
  now = new Date(2030, 0, 6, 8, 0, 5).getTime()
  await tick()
  assert.ok(runSignal)
  await set.execute({ time: '09:00' }, ctx)
  await tick()
  assert.equal(signalForRun()?.aborted, true)
  await delay(20)
  await handle?.dispose()
})
