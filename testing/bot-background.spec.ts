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
    id, source: 'user', interactionType: 'task', agentVisible: true,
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

function toolContext(): BotToolContext {
  return {
    bot: { id: 'news', dataDir: join(home, 'bots', 'news', 'data') },
    entity: { kind: 'bot', id: 'news', conversation: true }, sessionId: 'conversation:news', requestId: 'test',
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

test('资讯配置支持部分更新、暂停恢复、多订阅隔离与严格时间校验', async () => {
  const get = news.tools.find(tool => tool.name === 'get_news_subscription')!
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext()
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
  const second = await set.execute({ create: true, time: '10:00', topic: '体育' }, ctx) as { subscription: { subscriptionId: string } }
  const subscriptionId = second.subscription.subscriptionId
  await assert.rejects(set.execute({ enabled: false }, ctx), /编号/)
  await set.execute({ subscriptionId, remove: true }, ctx)
  const remaining = await get.execute({}, ctx) as typeof result
  assert.equal(remaining.subscription.topic, '科技')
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
    const edited = `exports.setup = async ctx => { await ctx.send({ message: '用户脚本' }) }`
    await writeFile(file, edited, 'utf8')
    await host.refresh()
    assert.deepEqual(events, ['用户脚本'])
    assert.equal(await readFile(file, 'utf8'), edited)
  } finally { await host.dispose() }
})

test('资讯后台到点只唤醒一次、跨重载去重、改时间和暂停不重启、移除 Task 不影响订阅', async () => {
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext()
  await set.execute({ time: '08:00', topic: '科技' }, ctx)
  let now = new Date(2030, 0, 5, 7, 59, 50).getTime()
  const setup = await loadNewsSetup(() => now)
  let tick: () => void | Promise<void> = () => undefined
  const events: string[] = []
  let present = true
  const background: BotBackgroundContext = {
    bot: ctx.bot, signal: new AbortController().signal,
    listTasks: async () => present ? [{ id: 'task-one', botId: 'news', title: '订阅', createdAt: 0 }] : [],
    setInterval() { assert.fail('资讯后台不应使用轮询') },
    setTimeout(callback, milliseconds) { if (milliseconds !== 100) tick = callback; return () => undefined },
    onTasksChanged() { return () => undefined }, onResume() { return () => undefined },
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
  assert.match(events[0], /订阅 [a-f0-9-]{36}/)
  await handle?.dispose()
})

test('资讯错过时间不补发；更改配置会中止旧版本在途唤醒', async () => {
  const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
  const ctx = toolContext()
  await set.execute({ time: '08:00', topic: '科技' }, ctx)
  let now = new Date(2030, 0, 5, 8, 2).getTime()
  const setup = await loadNewsSetup(() => now)
  let tick: () => void | Promise<void> = () => undefined
  let runSignal: AbortSignal | undefined
  const signalForRun = (): AbortSignal | undefined => runSignal
  const handle = await setup({
    bot: ctx.bot, signal: new AbortController().signal,
    listTasks: async () => [{ id: 'task-one', botId: 'news', title: '订阅', createdAt: 0 }],
    setInterval() { assert.fail('资讯后台不应使用轮询') },
    setTimeout(callback, milliseconds) { if (milliseconds !== 100) tick = callback; return () => undefined },
    onTasksChanged() { return () => undefined }, onResume() { return () => undefined }, log: message => assert.fail(message),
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


test('动态新增 Bot 自动加载，空闲和业务数据写入不重新扫描', async () => {
  let scans = 0
  const events: string[] = []
  const loader = await import('../src/main/agent-runtime/services/bot-loader')
  const host = new runtime.BotBackgroundHost({
    catalog: async () => { scans++; return loader.loadBotModules() },
    send: async (_id, input) => { events.push(input.message); return { status: 'completed', content: '' } },
  })
  try {
    host.start()
    const seed = join(home, 'bots', 'news', 'background.js')
    await waitFor(async () => { try { await readFile(seed); return true } catch { return false } })
    const id = 'dynamic-background'
    await script(id, `exports.setup = ctx => ctx.send({ taskId: 'task', message: '动态启动' }).then(() => undefined)`)
    await writeFile(join(home, 'bots', id, 'bot.json'), JSON.stringify(moduleFor(id).definition), 'utf8')
    await waitFor(() => events.includes('动态启动'))
    await delay(250)
    const idleScans = scans
    await mkdir(join(home, 'bots', id, 'data'), { recursive: true })
    await writeFile(join(home, 'bots', id, 'data', 'state.json'), '{}', 'utf8')
    await delay(1200)
    assert.equal(scans, idleScans, '空闲和业务数据变化不应触发 Bot 全量扫描')
    await rm(join(home, 'bots', id), { recursive: true, force: true })
    await waitFor(() => scans > idleScans)
  } finally { await host.dispose() }
})

test('资讯无订阅时不设定时器，配置监听、暂停及恢复重新对齐', async () => {
  const store = await import('../src/main/storage/session-store')
  await store.clearAllSessionsForTest()
  const task = await store.createBotExecution(news.definition, '订阅事件')
  assert.ok(task.kind === 'bot' && task.conversation)
  let now = new Date(2030, 0, 5, 7, 59, 50).getTime()
  const setup = await loadNewsSetup(() => now)
  const timers = new Map<() => void | Promise<void>, number>()
  let taskChanged: () => void | Promise<void> = () => undefined
  let resume: () => void | Promise<void> = () => undefined
  let scans = 0
  const sends: string[] = []
  const handle = await setup({
    bot: toolContext().bot, signal: new AbortController().signal,
    listTasks: async () => { scans++; return store.listBotTasks() },
    setInterval() { assert.fail('不应轮询') },
    setTimeout(callback, ms) { const fire = () => callback(); timers.set(fire, ms); return () => { timers.delete(fire) } },
    onTasksChanged(callback) { taskChanged = callback; return () => { taskChanged = () => undefined } },
    onResume(callback) { resume = callback; return () => { resume = () => undefined } },
    send: async input => { sends.push(input.message); return { status: 'completed', content: '' } },
    log: message => assert.fail(message),
  })
  try {
    assert.equal(timers.size, 0)
    const idleScans = scans
    await delay(1100)
    assert.equal(scans, idleScans)
    const set = news.tools.find(tool => tool.name === 'set_news_subscription')!
    const ctx = toolContext()
    await set.execute({ time: '08:00', topic: '科技' }, ctx)
    await waitFor(() => [...timers.values()].includes(100))
    const runChange = async () => {
      for (const [callback, ms] of [...timers]) if (ms === 100) { timers.delete(callback); await callback() }
    }
    await runChange()
    assert.ok([...timers.values()].includes(10_000), '只设置到下次推送的延迟')
    now = new Date(2030, 0, 5, 8, 0, 5).getTime()
    await resume()
    await waitFor(() => sends.length === 1)
    await set.execute({ enabled: false }, ctx)
    await waitFor(() => [...timers.values()].includes(100))
    await runChange()
    // 同一次原子写入可能触发多个文件事件，排空后到的防抖回调。
    await runChange()
    assert.deepEqual([...timers.values()], [], '暂停后无业务定时器')
    await store.clearSession(task, 'manual')
    await taskChanged()
    assert.equal(scans, 0)
    const get = news.tools.find(tool => tool.name === 'get_news_subscription')!
    const result = await get.execute({}, ctx) as { subscription: { enabled: boolean } }
    assert.equal(result.subscription.enabled, false)
  } finally { await handle?.dispose(); await store.clearAllSessionsForTest() }
})


test('启动尚在等待 setup 的异步工作时，退出先中止再等待', async () => {
  const module = moduleFor('startup-dispose')
  let started = false
  let aborted = false
  module.setup = async ctx => {
    started = true
    await ctx.send({ taskId: 'task', message: '等待退出' })
    aborted = ctx.signal.aborted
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
    await host.dispose()
    assert.equal(aborted, true)
  } finally { await host.dispose() }
})


test('宿主托管一次性定时器、按 Bot 筛选 Task 事件，并在退出后清理订阅', async () => {
  const store = await import('../src/main/storage/session-store')
  await store.clearAllSessionsForTest()
  const module = moduleFor('event-background')
  let fired = 0
  let changed = 0
  let resumed = 0
  module.setup = ctx => {
    ctx.setTimeout(() => { fired++ }, 10)
    const cancel = ctx.setTimeout(() => { assert.fail('已取消的定时器不应执行') }, 20)
    cancel()
    ctx.onTasksChanged(() => { changed++ })
    ctx.onResume(() => { resumed++ })
  }
  const host = new runtime.BotBackgroundHost({
    catalog: async () => [module],
    send: async () => ({ status: 'completed', content: '' }),
  })
  try {
    await host.refresh()
    await waitFor(() => fired === 1)
    const task = await store.createBotExecution(module.definition, '本 Bot')
    await waitFor(() => changed === 1)
    await store.createBotExecution(moduleFor('other-background').definition, '其他 Bot')
    await delay(35)
    assert.equal(changed, 1)
    assert.equal(fired, 1)
    host.recheck()
    await waitFor(() => resumed === 1)
    await store.deleteBotTask(task)
    await waitFor(() => changed === 2)
    await host.dispose()
    await store.createBotExecution(module.definition, '退出后')
    host.recheck()
    await delay(35)
    assert.equal(changed, 2)
    assert.equal(resumed, 1)
  } finally { await host.dispose(); await store.clearAllSessionsForTest() }
})
