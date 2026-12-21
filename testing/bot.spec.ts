/**
 * Bot 定义、用户 Bot 加载、会话执行与工具权限的确定性检查；数据根使用独立临时目录。
 *
 * 后端已改为「每个实体一条会话」：Bot 的历史、请求报文与日志都落在
 * `~/.parallax/sessions/task/<taskId>/<sessionId>/`，不再有 BotRun 收件箱、续聊轮次或归档概念。
 */
import assert from 'node:assert/strict'
import { createCliFixture } from './cli-fixture'
import { formatTranslationResult } from '../src/main/agent-runtime/bots/lingo/format-result'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { AgentQuestion } from '../src/shared/agent-protocol'
import type { StoredMessage } from '../src/shared/chat'
import { entityKey, type SessionEntity, type SessionStatus, type SessionLogEntry } from '../src/shared/session'
import type { DelegationComplete } from '../src/main/agent-runtime/bot/manager'

let home = ''
let welcome: typeof import('../src/main/services/bot-welcome')
let service: typeof import('../src/main/agent-runtime/services/bot-service')
let rules: typeof import('../src/main/agent-runtime/services/bot-rules-store')
let assets: typeof import('../src/main/agent-runtime/services/bot-assets')
let botCards: typeof import('../src/main/services/bots')
let loader: typeof import('../src/main/agent-runtime/services/bot-loader')
let sessionLog: typeof import('../src/main/agent-runtime/session-log')
let managerModule: typeof import('../src/main/agent-runtime/bot/manager')
let toolTypes: typeof import('../src/main/agent-runtime/tools/types')
let store: typeof import('../src/main/storage/session-store')
let paths: typeof import('../src/main/storage/paths')

before(async () => {
  // 所有数据模块必须在 PARALLAX_TEST_HOME 生效后再加载，否则 paths 会在真实用户目录上初始化
  home = await mkdtemp(join(tmpdir(), 'parallax-bot-test-'))
  process.env.PARALLAX_TEST_HOME = home
  welcome = await import('../src/main/services/bot-welcome')
  service = await import('../src/main/agent-runtime/services/bot-service')
  rules = await import('../src/main/agent-runtime/services/bot-rules-store')
  assets = await import('../src/main/agent-runtime/services/bot-assets')
  botCards = await import('../src/main/services/bots')
  loader = await import('../src/main/agent-runtime/services/bot-loader')
  sessionLog = await import('../src/main/agent-runtime/session-log')
  managerModule = await import('../src/main/agent-runtime/bot/manager')
  toolTypes = await import('../src/main/agent-runtime/tools/types')
  store = await import('../src/main/storage/session-store')
  paths = await import('../src/main/storage/paths')
})

beforeEach(async () => {
  // 每个用例从空会话与空用户 Bot 目录开始；工具缓存也要清，避免热更新用例互相影响
  fixtureEntities.clear()
  loader.clearBotToolCache()
  await store.clearAllSessionsForTest()
  await rm(join(home, 'bots'), { recursive: true, force: true })
})

after(async () => {
  await store.clearAllSessionsForTest()
  // 主 Agent 的上下文兼容性检查会打开记忆库，删除测试目录前先释放 SQLite 句柄。
  const { closeMemoryStore } = await import('../src/main/agent-runtime/services/memory/memory-store')
  await closeMemoryStore()
  await rm(home, { recursive: true, force: true })
})

test('欢迎页：固定文件可选、按来源读取，修改和删除后重新加载', async () => {
  const dir = await writeUserBot('welcome-test', { name: 'WelcomeTest' })
  assert.equal(await welcome.readBotWelcome('welcome-test'), null)
  await writeFile(join(dir, 'welcome.vue'), '<template><h1>你好，老大</h1></template>', 'utf8')
  const first = await welcome.readBotWelcome('welcome-test')
  assert.ok(first?.code.includes('你好，老大'))
  assert.ok(first?.code.includes('export default __welcome'))
  await writeFile(join(dir, 'welcome.vue'), '<template><h1>新欢迎页</h1></template>', 'utf8')
  assert.ok((await welcome.readBotWelcome('welcome-test'))?.code.includes('新欢迎页'))
  await rm(join(dir, 'welcome.vue'))
  assert.equal(await welcome.readBotWelcome('welcome-test'), null)
  assert.equal(assets.botAssetFile({ id: 'probe', source: 'user' }, 'welcome.vue'), join(home, 'bots', 'probe', 'welcome.vue'))
  assert.notEqual(assets.botAssetFile({ id: 'probe', source: 'builtin' }, 'welcome.vue'), join(home, 'bots', 'probe', 'welcome.vue'))
  await assert.rejects(welcome.readBotWelcome('../invalid'), /找不到 Bot/)
})

test('欢迎页：编译响应式脚本、事件与 scoped 样式，拒绝错误文件和外部依赖', () => {
  const page = welcome.compileBotWelcome(`<script setup>
import { ref } from 'vue'
defineProps({ bot: Object })
const emit = defineEmits(['fill', 'send'])
const text = ref('你好')
</script>
<template><button @click="emit('fill', text)">{{ bot.name }} {{ text }}</button></template>
<style scoped>button { color: var(--ink); }</style>`)
  assert.match(page.code, /from ['"]vue['"]/)
  assert.match(page.code, /__scopeId/)
  assert.match(page.css, /button\[data-v-/)
  assert.match(page.css, /var\(--ink\)/)
  assert.throws(() => welcome.compileBotWelcome('<template><div></template>'))
  assert.throws(() => welcome.compileBotWelcome('<script setup>const x = 1</script>'), /缺少 template/)
  assert.throws(() => welcome.compileBotWelcome('<template><div /></template><script setup>import x from "node:fs"</script>'), /只能从 vue 导入/)
  assert.throws(() => welcome.compileBotWelcome('<template src="./other.html" />'), /不支持 src/)
  assert.throws(() => welcome.compileBotWelcome('<template><div /></template><script setup lang="ts">const x: number = 1</script>'), /仅支持/)
})

/* ------------------------------ 假 LLM 与通用工具 ------------------------------ */

interface FakeToolCall {
  id: string
  name: string
  args?: Record<string, unknown>
}

interface FakeReply {
  content?: string
  toolCall?: FakeToolCall
  /** 让本次请求挂起，用于验证取消与排队；由测试主动 release。 */
  hold?: Promise<void>
}

interface FakeLlm {
  url: string
  requests: Array<Record<string, unknown>>
  stop: () => Promise<void>
}

type FakeResponder = (index: number, body: Record<string, unknown>) => FakeReply | Promise<FakeReply>

/** 本机替身 LLM：按请求序号返回文本或一次工具调用，全程不访问外部网络。 */
async function startLlm(responder: FakeResponder): Promise<FakeLlm> {
  const requests: Array<Record<string, unknown>> = []
  const server: Server = createServer(async (request, response) => {
    response.on('error', () => undefined)
    let raw = ''
    for await (const chunk of request) raw += String(chunk)
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(raw) as Record<string, unknown>
    } catch {
      body = {}
    }
    const index = requests.length
    requests.push(body)
    let reply: FakeReply
    try {
      reply = await responder(index, body)
    } catch {
      reply = { content: 'responder error' }
    }
    if (reply.hold) await reply.hold
    // 客户端可能已取消并断开，写响应前再确认一次
    if (response.writableEnded || response.destroyed) return
    try {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (reply.toolCall) {
        response.end(`data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: reply.toolCall.id,
                function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.args ?? {}) },
              }],
            },
          }],
        })}\n\ndata: [DONE]\n\n`)
      } else {
        response.end(`data: ${JSON.stringify({
          choices: [{ delta: { content: reply.content ?? '' } }],
        })}\n\ndata: [DONE]\n\n`)
      }
    } catch {
      // 连接已关闭：忽略
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试 LLM 服务器启动失败')
  return {
    url: `http://127.0.0.1:${address.port}/v1/chat/completions`,
    requests,
    stop: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

interface ManagerHooks {
  onResult?: (result: import('../src/shared/task-protocol').BotResultNotice) => void
  onLog?: (entity: SessionEntity, entry: SessionLogEntry) => void
  onMessage?: (entity: SessionEntity, message: StoredMessage) => void
  onStatus?: (entity: SessionEntity, status: SessionStatus) => void
  onQuestion?: (entity: SessionEntity, questionId: string, questions: AgentQuestion[]) => void
  onDelegationComplete?: (payload: DelegationComplete) => void
}

/** 构造 BotManager；registry 可按用例替换（验证工具重名等）。 */
function makeManager(
  url: string,
  hooks: ManagerHooks = {},
  registry = new toolTypes.ToolRegistry(),
) {
  const manager = new managerModule.BotManager({
    registry,
    getConfig: async () => ({ url, apiKey: 'test', model: 'test' }),
    onStatus: (entity, status) => hooks.onStatus?.(entity, status),
    onMessage: (entity, message) => hooks.onMessage?.(entity, message),
    onQuestion: (entity, questionId, questions) => hooks.onQuestion?.(entity, questionId, questions),
    onProgress: () => undefined,
    onLog: (entity, entry) => hooks.onLog?.(entity, entry),
    onResult: hooks.onResult,
    onDelegationComplete: (payload) => hooks.onDelegationComplete?.(payload),
  })
  return bindTaskFixture(manager)
}

function bindTaskFixture(manager: InstanceType<typeof managerModule.BotManager>) {
  const send = manager.send.bind(manager)
  manager.send = async (botId, text, origin, options = {}) => {
    if (options.entity || options.taskId) return send(botId, text, origin, options)
    const bot = await service.findBot(botId)
    if (!bot || !text.trim()) return send(botId, text, origin, options)
    const entity = entityOf(botId)
    if (bot.interactionType === 'stateless' || (entity.kind === 'bot' && !entity.taskId)) {
      const created = await store.createBotExecution(bot, text)
      Object.assign(entity, created)
    }
    return send(botId, text, origin, { ...options, entity })
  }
  const preview = manager.previewContext.bind(manager)
  manager.previewContext = (botId, scope) => preview(botId, scope ?? fixtureEntities.get(botId))
  return manager
}

function createManager(llm: FakeLlm, hooks: ManagerHooks = {}) {
  return makeManager(llm.url, hooks)
}

const fixtureEntities = new Map<string, SessionEntity>()
function entityOf(botId: string): SessionEntity {
  let entity = fixtureEntities.get(botId)
  if (!entity) { entity = { kind: 'bot', id: botId }; fixtureEntities.set(botId, entity) }
  return entity
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

test('猜人名：设定谜底沿用普通工具事件、落盘与聊天展示', async () => {
  const { decodeStoredMessage } = await import('../src/shared/chat')
  const llm = await startLlm(index => index === 0
    ? { toolCall: { id: 'secret-answer', name: 'set_answer', args: { answer: '李白' } } }
    : { content: '准备好了，请提问。' })
  const manager = createManager(llm)
  const events: Array<{ type: string; payload: Record<string, unknown> }> = []
  try {
    const first = await (await manager.send('name-game', '你出题，我猜。', 'user', { onEvent: (type, payload) => events.push({ type, payload }) })).completion
    assert.equal(first.status, 'completed')
    assert.deepEqual(events.find(event => event.type === 'tool.start')?.payload.details, { answer: '李白' })
    assert.ok(events.some(event => event.type === 'tool.result'))
    const stored = await store.loadSessionMessages(entityOf('name-game'))
    const step = stored.find(message => message.toolEvents?.some(event => event.name === 'set_answer'))
    assert.ok(step)
    assert.deepEqual(decodeStoredMessage(step).toolEvents[0].parameters, { answer: '李白' })
    assert.ok(!stored.some(message => message.content.includes('李白')))
    const messages = llm.requests[1].messages as Array<Record<string, unknown>>
    const callIndex = messages.findIndex(message => Array.isArray(message.tool_calls) && JSON.stringify(message.tool_calls).includes('李白'))
    assert.ok(callIndex >= 0, '当前轮后续请求沿用普通工具调用参数')
    assert.equal(messages[callIndex + 1].role, 'tool')
    assert.equal(messages[callIndex + 1].tool_call_id, 'secret-answer')
    const next = await manager.send('name-game', '是诗人吗？', 'user')
    assert.equal((await next.completion).status, 'completed')
    const warm = llm.requests[2].messages as typeof messages
    assert.deepEqual(warm.slice(0, messages.length), messages)
    assert.deepEqual(warm.slice(messages.length).map(item => item.content), ['准备好了，请提问。', '是诗人吗？'])
    await manager.dispose()
    const restarted = createManager(llm)
    try {
      const preview = await restarted.previewContext('name-game')
      assert.deepEqual(preview.messages[callIndex].tool_calls, messages[callIndex].tool_calls)
      const resumed = await restarted.send('name-game', '继续', 'user')
      assert.equal((await resumed.completion).status, 'completed')
      assert.deepEqual((llm.requests[3].messages as typeof messages).slice(0, warm.length), warm)
    } finally {
      await restarted.dispose()
    }
  } finally {
    await manager.dispose()
    await llm.stop()
  }
})

function createGate(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number, label: string): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return
    await delay(10)
  }
  throw new Error(`等待超时：${label}`)
}

interface UserBotSpec {
  name?: string
  tag?: string
  description?: string
  tools?: string[]
  notifyAgent?: boolean
  maxSteps?: number
  timeoutMs?: number
}

/** 写一个用户 Bot 目录；默认字段刻意最小，用例只覆盖自己关心的部分。 */
async function writeUserBot(
  id: string,
  spec: UserBotSpec = {},
  files: { rules?: string; tools?: string } = {},
): Promise<string> {
  const dir = join(home, 'bots', id)
  await mkdir(dir, { recursive: true })
  const definition = {
    name: spec.name ?? `Bot-${id}`,
    // 每个用例使用独立标签，避免不同用户 Bot 的默认标签互相冲突
    tag: spec.tag ?? `测试${id.slice(0, 8)}`,
    description: spec.description ?? '自动化测试 Bot',
    tools: spec.tools ?? [],
    interactionType: 'task',
    agentVisible: true,
    ...(spec.notifyAgent === undefined ? {} : { notifyAgent: spec.notifyAgent }),
    ...(spec.maxSteps === undefined ? {} : { maxSteps: spec.maxSteps }),
    ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
  }
  await writeFile(join(dir, 'bot.json'), JSON.stringify(definition), 'utf8')
  if (files.rules !== undefined) await writeFile(join(dir, 'rules.md'), files.rules, 'utf8')
  if (files.tools !== undefined) await writeFile(join(dir, 'tools.js'), files.tools, 'utf8')
  return dir
}

async function readConversation(entity: SessionEntity): Promise<{
  version?: number
  sessionId: string
  messages: StoredMessage[]
}> {
  const sessionId = store.activeSessionId(entity)
  assert.ok(sessionId, '会话尚未创建')
  return JSON.parse(await readFile(paths.sessionConversationFile(entity, sessionId), 'utf8'))
}

async function readRows(file: string): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(file, 'utf8').catch(() => '')
  const rows: Array<Record<string, unknown>> = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      // 并发写入时可能读到半行，忽略后下一轮再读
    }
  }
  return rows
}

/* ----------------------------------- 用例 ----------------------------------- */

test('头像：支持 PNG / JPG 二进制，优先 SVG，并在文件删除后回退', async () => {
  const id = 'avatar-test'
  const dir = await writeUserBot(id, { name: 'AvatarTest' })
  const avatar = async () => (await botCards.listBotCards()).find(card => card.id === id)!.avatar
  const fallback = await avatar()
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x80, 0xff, 0xd9])
  await writeFile(join(dir, 'avatar.jpg'), jpg)
  assert.equal(await avatar(), `data:image/jpeg;base64,${jpg.toString('base64')}`)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5XcAAAAASUVORK5CYII=', 'base64')
  await writeFile(join(dir, 'avatar.png'), png)
  assert.equal(await avatar(), `data:image/png;base64,${png.toString('base64')}`)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>中文头像</title></svg>'
  await writeFile(join(dir, 'avatar.svg'), svg, 'utf8')
  assert.equal(await avatar(), `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
  await rm(join(dir, 'avatar.svg'))
  assert.equal(await avatar(), `data:image/png;base64,${png.toString('base64')}`)
  await rm(join(dir, 'avatar.png'))
  assert.equal(await avatar(), `data:image/jpeg;base64,${jpg.toString('base64')}`)
  await rm(join(dir, 'avatar.jpg'))
  assert.equal(await avatar(), fallback)
})

test('固定 Bot 由代码定义且 ID 唯一', async () => {
  const loaded = await service.loadBots()
  assert.ok(loaded.length > 0)
  assert.equal(new Set(loaded.map(item => item.id.toLowerCase())).size, loaded.length)
  for (const item of loaded) {
    assert.ok(item.id && item.name && item.tag, `${item.id} 缺少必填字段`)
    assert.ok(item.maxSteps > 0 && item.timeoutMs > 0)
  }
  assert.ok(loaded.every(item => !('notifyAgent' in item)))
  assert.ok(loaded.some(item => item.id === 'forge' && item.tools.includes('write')))
  const draft = loaded.find(item => item.id === 'draft')
  assert.equal(draft?.source, 'builtin')
  assert.equal(draft?.tag, '设计稿')
  assert.ok(draft?.tools.includes('write'))
  assert.ok(draft?.tools.includes('grep'))
  assert.ok(draft?.tools.includes('edit'))
  assert.ok((await assets.readBotAsset(draft!, 'avatar.svg'))?.startsWith('<svg'))
  assert.match((await assets.readBotAsset(draft!, 'rules.md')) ?? '', /单文件交付/)
  const office = loaded.find(item => item.id === 'office')
  assert.equal(office?.name, 'Office')
  assert.equal(office?.interactionType, 'task')
  for (const name of ['word_process', 'excel_process', 'ppt_process']) assert.ok(office?.tools.includes(name))
  assert.ok(!office?.tools.includes('office_process'))
  assert.ok(office?.tools.includes('deliver_artifact'))
  assert.ok((await assets.readBotAvatar(office!))?.startsWith('data:image/svg+xml;base64,'))
  assert.match((await assets.readBotAsset(office!, 'rules.md')) ?? '', /Word/)
  assert.equal(loaded.some(item => item.id === 'probe'), false)
  assert.equal(await service.findBot('Probe'), undefined)
})

test('后台唤醒继续原 Task；脚本重载只取消自身排队消息，不影响用户回合', async () => {
  const id = 'background-queue'
  await writeUserBot(id)
  const gate = createGate()
  const llm = await startLlm(index => ({ content: '完成', ...(index === 0 ? { hold: gate.promise } : {}) }))
  const manager = createManager(llm)
  try {
    const first = await manager.send(id, '用户正在执行', 'user')
    await waitFor(() => llm.requests.length === 1, 3000, '用户回合开始')
    const taskId = first.entity.kind === 'bot' ? first.entity.taskId : undefined
    assert.ok(taskId)
    const controller = new AbortController()
    const queued = await manager.send(id, '旧脚本排队唤醒', 'agent', { taskId, signal: controller.signal, wakeAgent: false })
    controller.abort()
    assert.equal((await withTimeout(queued.completion, 1000, '排队唤醒未及时取消')).status, 'cancelled')
    gate.release()
    assert.equal((await first.completion).status, 'completed')
    const next = await manager.send(id, '新脚本继续原任务', 'agent', { taskId, wakeAgent: false })
    assert.equal((await next.completion).status, 'completed')
    assert.equal(llm.requests.length, 2)
    const saved = await readConversation(first.entity)
    assert.ok(saved.messages.some(message => message.content === '新脚本继续原任务'))
    assert.ok(!saved.messages.some(message => message.content === '旧脚本排队唤醒'))
    assert.equal((await store.listBotTasks()).filter(task => task.botId === id).length, 1)
    const foreign = await service.findBot('forge')
    const foreignEntity = await store.createBotExecution(foreign!, '其他 Bot 的任务')
    assert.ok(foreignEntity.kind === 'bot' && foreignEntity.taskId)
    await assert.rejects(manager.send(id, '不允许跨 Bot 唤醒', 'agent', { taskId: foreignEntity.taskId }), /不属于此 Bot/)
    await store.deleteBotTask(first.entity)
    await assert.rejects(manager.send(id, '不允许恢复已删除任务', 'agent', { taskId }), /任务不存在/)
  } finally {
    gate.release()
    await manager.dispose()
    await llm.stop()
  }
})

test('Bot 查找只使用当前身份，Programmer资源随当前 id 读取', async () => {
  const bot = await service.findBot('Programmer')
  assert.equal(bot?.id, 'programmer')
  assert.equal((await service.findBot(' PROGRAMMER '))?.id, bot?.id)
  assert.equal((await service.findBot('编程开发'))?.id, bot?.id)
  for (const oldName of ['programmer-pang', '程序员小胖', '小胖', 'Programmer Pang', 'Arm', 'cc']) {
    assert.equal(await service.findBot(oldName), undefined, oldName)
  }
  assert.match((await assets.readBotAsset(bot!, 'rules.md')) ?? '', /^# Programmer/)
  const avatarData = await readFile(assets.botAssetFile(bot!, 'avatar.svg'))
  const avatar = `data:image/svg+xml;base64,${avatarData.toString('base64')}`
  assert.equal(await assets.readBotAvatar(bot!), avatar)
  assert.ok((await botCards.listBotCards()).some(card => card.id === bot?.id && card.name === 'Programmer' && card.avatar === avatar))

  // 已移除的字段不参与查找、冲突校验或卡片投影。
  const dir = await writeUserBot('current-bot', { name: 'CurrentBot', tag: '当前测试' })
  const file = join(dir, 'bot.json')
  const raw = JSON.parse(await readFile(file, 'utf8'))
  raw.aliases = ['lingo', '旧测试名称']
  await writeFile(file, JSON.stringify(raw), 'utf8')
  assert.equal((await service.findBot('CurrentBot'))?.id, 'current-bot')
  assert.equal(await service.findBot('旧测试名称'), undefined)
  assert.deepEqual((await loader.loadBotCatalog()).errors, [])
  assert.ok((await service.loadBots()).every(item => !('aliases' in item)))
  assert.ok((await botCards.listBotCards()).every(item => !('aliases' in item)))
})

test('浏览器与桌面按组注册供 Agent 加载，内置 Bot 不自动获得权限', async () => {
  const { AgentCore } = await import('../src/main/agent-runtime/core')
  const { DESKTOP_TOOL_NAMES } = await import('../src/main/agent-runtime/tools/desktop-tools')
  const { BROWSER_TOOL_NAMES } = await import('../src/main/agent-runtime/tools/browser-tools')
  const desktop = [...DESKTOP_TOOL_NAMES]
  let registered = new toolTypes.ToolRegistry()
  const original = toolTypes.ToolRegistry.prototype.register
  toolTypes.ToolRegistry.prototype.register = function (tool) {
    registered = this
    return original.call(this, tool)
  }
  let core: InstanceType<typeof AgentCore> | undefined
  try {
    core = new AgentCore({
      onBotStatus() {}, onBotMessage() {}, onBotQuestion() {},
      onBotProgress() {}, onDelegationComplete() {},
    })
  } finally {
    toolTypes.ToolRegistry.prototype.register = original
    core?.dispose()
  }
  assert.ok(registered.names().includes('read'))
  assert.deepEqual(registered.expandNames(['browser', 'browser_click']), BROWSER_TOOL_NAMES)
  assert.ok(!registered.definitions(false, true, new Set()).some(tool => tool.name === 'browser_connect'))
  assert.ok(registered.lazyIndex().some(tool => tool.name === 'browser'))
  assert.ok(registered.definitions(false, true, new Set(BROWSER_TOOL_NAMES)).some(tool => tool.name === 'browser_connect'))
  assert.deepEqual(registered.expandNames(['desktop', 'mouse_click']), desktop)
  assert.ok(!registered.definitions(false, true, new Set()).some(tool => desktop.includes(tool.name)))
  assert.ok(registered.lazyIndex().some(tool => tool.name === 'desktop'))
  assert.ok(registered.definitions(false, true, new Set(DESKTOP_TOOL_NAMES)).some(tool => tool.name === 'mouse_click'))
  for (const name of desktop) assert.ok(registered.botToolNames().includes(name), name)
  for (const bot of await service.loadBots()) {
    assert.ok(bot.tools.every(name => ![...desktop, ...BROWSER_TOOL_NAMES, 'browser', 'desktop'].includes(name)), bot.id)
  }
})

test('桌面工具截图坐标换算包含裁剪原点和缩放', async () => {
  const { mapVisualPoint } = await import('../src/main/agent-runtime/tools/desktop/native/screen')
  const meta = {
    id: 1,
    region: { x: -1920, y: 100, width: 1920, height: 1080 },
    visual: { width: 1280, height: 720 },
    displayBounds: { x: -1920, y: 0, width: 1920, height: 1200 },
    displayId: 1,
    viewOnly: false,
    displaySignature: '',
    foreground: '',
    actionSeq: 0,
  }
  assert.deepEqual(mapVisualPoint(meta, 640, 360), { x: -960, y: 640 })
  assert.throws(() => mapVisualPoint(meta, 1280, 0), /超出视觉图/)
})

test('桌面帧差：局部与整屏比例共用阈值，聚焦矩形按物理落点和缩放换算', async () => {
  const { DIFF_LOCAL_RATIO, diffRatiosPixels, focusRectForPoint, isChangeSignificant } = await import('../src/shared/frame-diff')
  const bounds = { x: -1920, y: 0, width: 1920, height: 1080 }
  const width = 640
  const height = 360
  const focus = focusRectForPoint({ x: -960, y: 540 }, bounds, width, height)
  assert.deepEqual(focus, { x: 247, y: 107, width: 147, height: 147 })
  const base = new Uint8Array(width * height * 4)
  const same = diffRatiosPixels(base, new Uint8Array(base.length), width, height, focus)
  assert.deepEqual(same, { global: 0, local: 0 })
  assert.equal(isChangeSignificant(same), false)
  const changed = new Uint8Array(base)
  for (let row = Math.round(focus.y); row < Math.round(focus.y + focus.height); row++) {
    for (let col = Math.round(focus.x); col < Math.round(focus.x + focus.width); col++) {
      const i = (row * width + col) * 4
      changed[i] = 255
    }
  }
  const ratios = diffRatiosPixels(base, changed, width, height, focus)
  assert.ok(ratios.local > DIFF_LOCAL_RATIO, `局部变化比例 ${ratios.local} 应超过阈值`)
  assert.equal(isChangeSignificant(ratios), true)
})

test('Bot 规范：默认规范 + 用户补充拼接，保存/重置与校验', async () => {
  const lingo = await service.findBot('lingo')
  assert.ok(lingo)

  const base = await rules.readBotRules('lingo')
  assert.equal(base.source, 'default')
  assert.equal(base.customContent, '')
  assert.ok(base.content.length > 0)
  assert.equal(base.defaultContent, base.content)
  // 用户补充统一写 `bots/<id>/rules.custom.md`，不再有独立的 bot-rules 目录
  assert.equal(base.path, paths.botCustomRulesFile('lingo'))
  assert.equal(existsSync(base.path), false)

  const saved = await rules.saveBotRules('lingo', '只输出英文。')
  assert.equal(saved.source, 'file')
  assert.equal(saved.customContent, '只输出英文。')
  assert.ok(saved.content.startsWith(`${base.defaultContent}\n\n`))
  assert.ok(saved.content.endsWith('只输出英文。'))
  assert.equal(existsSync(paths.botCustomRulesFile('lingo')), true)

  const resolved = await rules.resolveBotRules(lingo)
  assert.ok(resolved.startsWith(saved.defaultContent))
  assert.ok(resolved.endsWith('只输出英文。'))

  const resaved = await rules.saveBotRules('lingo', '只输出英文，不要解释。')
  assert.equal(resaved.customContent, '只输出英文，不要解释。')
  assert.ok((await rules.resolveBotRules(lingo)).endsWith('只输出英文，不要解释。'))

  await assert.rejects(rules.saveBotRules('lingo', '   '), /不能为空/)
  await assert.rejects(rules.saveBotRules('not-a-bot', 'x'), /找不到 Bot/)
  await assert.rejects(rules.saveBotRules('lingo', 'x'.repeat(16_001)), /上限/)

  const reset = await rules.resetBotRules('lingo')
  assert.equal(reset.source, 'default')
  assert.equal(reset.customContent, '')
  assert.equal(await rules.resolveBotRules(lingo), reset.defaultContent)
})

test('用户 Bot 规范：默认来自 rules.md，补充写 rules.custom.md', async () => {
  const id = 'term-keeper'
  await writeUserBot(id, {
    name: 'TermKeeper', tag: '术语', description: '按术语表翻译', notifyAgent: false,
  }, { rules: '按术语表翻译。\n' })

  const snapshot = await rules.readBotRules(id)
  assert.equal(snapshot.defaultContent, '按术语表翻译。')
  assert.equal(snapshot.customContent, '')
  assert.equal(snapshot.source, 'default')
  assert.equal(snapshot.path, paths.botCustomRulesFile(id))

  const saved = await rules.saveBotRules(id, '保留英文术语。')
  assert.equal(saved.content, '按术语表翻译。\n\n保留英文术语。')
  const definition = await service.findBot(id)
  assert.ok(definition)
  assert.equal(await rules.resolveBotRules(definition), '按术语表翻译。\n\n保留英文术语。')
})

test('删除用户 Bot 同时清掉定义目录与会话目录，忙时拒绝', async () => {
  const id = 'removable-bot'
  const dir = await writeUserBot(id, { name: 'Removable' })
  await writeFile(join(dir, 'rules.custom.md'), '补充规范', 'utf8')
  const entity = entityOf(id)
  await store.ensureSession(entity)

  assert.ok((await botCards.listBotCards()).some(card => card.id === id && card.source === 'user'))
  await assert.rejects(botCards.deleteUserBot('lingo'), /只能删除/)
  await assert.rejects(botCards.deleteUserBot('../bots'), /标识无效/)

  // 执行中或等待回答时不能删除
  store.setSessionStatus(entity, 'running')
  await assert.rejects(botCards.deleteUserBot(id), /正在执行|请等待/)
  store.setSessionStatus(entity, 'idle')

  await botCards.deleteUserBot(id)
  assert.equal(existsSync(dir), false)
  // 会话在 sessions/task/bot-<id>/，与定义分根，必须一并删除
  assert.equal(existsSync(paths.sessionEntityDir(entity)), false)
  assert.equal((await botCards.listBotCards()).some(card => card.id === id), false)
})

test('Bot 上下文：空会话只读，执行中与请求一致，结束后重建历史，清空后隔离', async () => {
  const id = 'context-bot'
  await writeUserBot(id, { name: 'ContextBot', tools: ['ping'], maxSteps: 3 }, {
    rules: '专属规范，临时目录：{{PARALLAX_TEMP_DIR}}',
    tools: `export const tools = [{ name: 'ping', description: '上下文测试工具', parameters: { type: 'object', properties: {} }, execute() { return '工具回执' } }]`,
  })
  await writeUserBot('other-context', { name: 'OtherContext' }, { rules: '另一个 Bot 的规范' })
  const gate = createGate()
  const llm = await startLlm(index => index === 0
    ? { toolCall: { id: 'context-call', name: 'ping', args: {} } }
    : { content: '上下文回复', hold: gate.promise })
  const pushed: StoredMessage[] = []
  const manager = createManager(llm, { onMessage: (_entity, message) => pushed.push(message) })
  try {
    const entity = entityOf(id)
    const empty = await manager.previewContext(id)
    assert.equal(store.activeSessionId(entity), null)
    assert.deepEqual(empty.messages.map(message => message.role), ['system'])
    assert.match(String(empty.messages[0].content), /专属规范/)
    const { buildSystemInfoBlock } = await import('../src/main/agent-runtime/services/system-info')
    const systemInfo = await buildSystemInfoBlock()
    assert.ok(systemInfo.includes(`桌面地址：${join(home, 'Desktop')}`))
    assert.match(systemInfo, /系统版本：.+/)
    assert.match(systemInfo, /命令环境：.+/)
    assert.ok(String(empty.messages[0].content).includes(systemInfo))
    const builtin = await manager.previewContext('name-game')
    assert.ok(String(builtin.messages[0].content).includes(systemInfo))
    assert.deepEqual(empty.tools, [{ name: 'ping', description: '上下文测试工具' }])
    await assert.rejects(manager.previewContext('missing-context'), /找不到 Bot/)

    const { completion } = await manager.send(id, '本 Bot 的消息', 'user')
    await waitFor(() => llm.requests.length === 2, 3000, '第二次请求')
    const running = await manager.previewContext(id)
    // 请求适配层只发送模型字段，轮次与时间属于本地上下文元数据。
    const requestMessages = running.messages.map(({ role, content, tool_calls, tool_call_id }) => ({
      role, content, tool_calls, tool_call_id,
    }))
    assert.deepEqual(JSON.parse(JSON.stringify(requestMessages)), llm.requests[1].messages)
    assert.ok(running.messages.some(message => message.role === 'tool'))
    assert.match(String(running.messages[0].content), /专属规范/)
    assert.ok(!String(running.messages[0].content).includes('{{PARALLAX_TEMP_DIR}}'))
    const other = await manager.previewContext('other-context')
    assert.equal(other.messages.length, 1)
    assert.deepEqual(other.tools, [])
    assert.ok(!JSON.stringify(other).includes('本 Bot 的消息'))

    gate.release()
    await completion
    assert.deepEqual(pushed, (await readConversation(entity)).messages)
    assert.equal(pushed[1].toolEvents?.[0].name, 'ping')
    const finished = await manager.previewContext(id)
    assert.ok(finished.messages.some(message => message.content === '上下文回复'))
    await store.clearSession(entity, 'manual')
    const cleared = await manager.previewContext(id)
    assert.deepEqual(cleared.messages.map(message => message.role), ['system'])
    assert.ok(!JSON.stringify(cleared).includes('本 Bot 的消息'))
  } finally {
    gate.release()
    manager.dispose()
    await llm.stop()
  }
})

test('Bot 单会话：send 完成后写入会话原文、请求报文与连续日志，状态回到 idle', async () => {
  const id = 'single-bot'
  await writeUserBot(id, { name: 'SingleBot', maxSteps: 2 })
  const llm = await startLlm(index => ({ content: `第${index + 1}轮回复` }))
  const statuses: SessionStatus[] = []
  const manager = createManager(llm, { onStatus: (_entity, status) => statuses.push(status) })
  try {
    const entity = entityOf(id)
    const { turn, completion } = await manager.send(id, '你好', 'user')
    assert.equal(turn, 1)
    const result = await completion
    assert.deepEqual(result, { status: 'completed', content: '第1轮回复' })

    assert.equal(store.getSessionStatus(entity), 'idle')
    assert.equal(manager.isBusy(entity), false)
    assert.ok(statuses.includes('running'))
    assert.equal(statuses[statuses.length - 1], 'idle')

    const conversation = await readConversation(entity)
    assert.equal(conversation.sessionId, store.activeSessionId(entity))
    assert.deepEqual(conversation.messages.map(item => item.role), ['user', 'assistant'])
    assert.deepEqual(conversation.messages.map(item => [item.from, item.to]), [
      ['user', `bot:${id}`],
      [`bot:${id}`, 'user'],
    ])
    assert.deepEqual(conversation.messages.map(item => item.content), ['你好', '第1轮回复'])
    assert.deepEqual(conversation.messages.map(item => item.turn), [1, 1])

    const sessionId = store.activeSessionId(entity)
    assert.ok(sessionId)
    // 请求报文由 streamComplete 异步落盘（不阻塞对话），等两条都写完再断言
    const requestsFile = paths.sessionRequestsFile(entity, sessionId)
    await waitFor(async () => (await readRows(requestsFile)).length >= 2, 3000, '请求报文落盘')
    const requests = await readRows(requestsFile)
    assert.deepEqual(requests.map(row => row.type), ['request', 'reply'])
    assert.deepEqual(requests.map(row => row.entity), [entityKey(entity), entityKey(entity)])
    assert.deepEqual(requests.map(row => row.turn), [1, 1])

    const entries = await sessionLog.readSessionLogs(entity, 1000)
    assert.ok(entries.length >= 3)
    // seq 在单个会话内从 1 严格递增
    assert.deepEqual(entries.map(entry => entry.seq), entries.map((_, index) => index + 1))
    assert.ok(entries.some(entry => entry.kind === 'session'))
    assert.ok(entries.some(entry => entry.kind === 'llm'))
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('Lingo 展示：单词、短句保留原文，超过 200 字符的长文只展示译文、语言与定义', () => {
  for (const original of ['hello', 'The meeting starts at ten tomorrow.', '文'.repeat(200), '文'.repeat(201), 'A long original paragraph. '.repeat(20)]) {
    const shown = formatTranslationResult(JSON.stringify({ results: [{
      original, translation: '完整译文', sourceLanguage: '原语言', targetLanguage: '目标语言', definition: '含义说明',
    }] }))
    const short = original.length <= 200
    assert.equal(shown.includes('**原文：**'), short)
    assert.equal(shown.includes(original), short)
    assert.match(shown, /完整译文/)
    assert.match(shown, /原语言 → 目标语言/)
    assert.match(shown, /含义说明/)
  }
})

test('结构化 Bot：成功只推送格式化后的完整正文，校验失败不推送原始 JSON', async () => {
  const replies = [JSON.stringify({ results: [{
    original: 'hello', translation: '你好', sourceLanguage: '英文', targetLanguage: '中文', definition: '问候语。',
  }] }), '{"results":[]}']
  const llm = await startLlm(index => ({ content: replies[index] }))
  const pushed: StoredMessage[] = []
  const tokens: unknown[] = []
  const manager = createManager(llm, { onMessage: (_entity, message) => pushed.push(message) })
  try {
    for (const expected of ['completed', 'failed']) {
      tokens.length = 0
      const { completion } = await manager.send('lingo', 'hello', 'user', {
        onEvent: (type, payload) => { if (type === 'llm.token') tokens.push(payload.text) },
      })
      const result = await completion
      assert.equal(result.status, expected)
      const message = pushed[pushed.length - 1]
      assert.deepEqual(tokens, expected === 'completed' ? [message.content] : [])
      assert.equal(message.content.startsWith('{'), false)
      assert.match(message.content, expected === 'completed' ? /你好/ : /任务失败/)
      assert.equal(message.content, (await readConversation(entityOf('lingo'))).messages.at(-1)?.content)
    }
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('普通 Bot：继续推送文本 token', async () => {
  await writeUserBot('stream-bot')
  const llm = await startLlm(() => ({ content: '普通流式回复' }))
  const manager = createManager(llm)
  const tokens: unknown[] = []
  try {
    const { completion } = await manager.send('stream-bot', '你好', 'user', {
      onEvent: (type, payload) => { if (type === 'llm.token') tokens.push(payload.text) },
    })
    assert.equal((await completion).status, 'completed')
    assert.equal(tokens.join(''), '普通流式回复')
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('Bot 清空期间完成的旧回合不推送到新会话', async () => {
  const id = 'cleared-result-bot'
  await writeUserBot(id, { name: 'ClearedResultBot' })
  const gate = createGate()
  const llm = await startLlm(() => ({ content: '旧回合结果', hold: gate.promise }))
  const pushed: StoredMessage[] = []
  const manager = createManager(llm, { onMessage: (_entity, message) => pushed.push(message) })
  try {
    const { completion } = await manager.send(id, '旧回合输入', 'agent')
    await waitFor(() => llm.requests.length === 1, 3000, '旧回合开始请求')
    await store.clearSession(entityOf(id), 'manual')
    pushed.length = 0
    gate.release()
    await completion
    assert.deepEqual(pushed, [])
  } finally {
    gate.release()
    manager.dispose()
    await llm.stop()
  }
})

test('Bot 多轮：第二次 send 的 turn 为 2，历史带入上一轮', async () => {
  const id = 'multi-bot'
  await writeUserBot(id, { name: 'MultiBot', maxSteps: 2 })
  const llm = await startLlm(index => ({ content: `第${index + 1}轮回复` }))
  const manager = createManager(llm)
  try {
    const entity = entityOf(id)
    const first = await manager.send(id, '第一条', 'user')
    assert.equal(first.turn, 1)
    assert.equal((await first.completion).content, '第1轮回复')

    const second = await manager.send(id, '第二条', 'user')
    assert.equal(second.turn, 2)
    assert.equal((await second.completion).content, '第2轮回复')

    const conversation = await readConversation(entity)
    assert.deepEqual(conversation.messages.map(item => item.turn), [1, 1, 2, 2])
    assert.deepEqual(conversation.messages.map(item => item.content), [
      '第一条', '第1轮回复', '第二条', '第2轮回复',
    ])

    // 第二次请求的上下文包含上一轮的原文与回复
    assert.equal(llm.requests.length, 2)
    const secondBody = JSON.stringify((llm.requests[1] as { messages?: unknown }).messages)
    for (const text of ['第一条', '第1轮回复', '第二条']) {
      assert.ok(secondBody.includes(text), `第二次请求缺少：${text}`)
    }
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('委托来源：user 消息带 origin/delegationId，完成后回调 onDelegationComplete', async () => {
  const id = 'delegate-bot'
  await writeUserBot(id, { name: 'DelegateBot', maxSteps: 2 })
  const llm = await startLlm(() => ({ content: '委托完成' }))
  const completed: DelegationComplete[] = []
  const pushed: StoredMessage[] = []
  const manager = createManager(llm, {
    onMessage: (_entity, message) => pushed.push(message),
    onStatus: (_entity, status) => {
      if (status === 'idle') assert.equal(pushed.at(-1)?.content, '委托完成')
    },
    onDelegationComplete: payload => completed.push(payload),
  })
  try {
    const entity = entityOf(id)
    const { turn, completion } = await manager.send(id, '检查项目', 'agent', { delegationId: 'delegation-1' })
    assert.equal(turn, 1)
    assert.equal((await completion).status, 'completed')

    const conversation = await readConversation(entity)
    assert.equal(conversation.messages[0].role, 'user')
    assert.equal(conversation.messages[0].origin, 'agent')
    assert.equal(conversation.messages[0].delegationId, 'delegation-1')
    assert.deepEqual(conversation.messages.map(item => [item.from, item.to, item.delegationId]), [
      ['agent', `bot:${id}`, 'delegation-1'],
      [`bot:${id}`, 'agent', 'delegation-1'],
    ])
    assert.equal(conversation.messages[0].content, '检查项目')
    // 无需用户再发消息或主动读快照，委托结果已随会话事件推送，消息 ID 与落盘一致。
    assert.deepEqual(pushed, conversation.messages)

    assert.deepEqual(completed, [{
      botId: id,
      botName: 'DelegateBot',
      taskId: entity.kind === 'bot' ? entity.taskId : undefined,
      delegationId: 'delegation-1',
      status: 'completed',
      summary: '委托完成',
      wakeAgent: true,
      wakeSignal: undefined,
      agentSessionId: undefined,
    }])
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('忙碌排队：同一 Bot 第二条在第一条完成后才落盘，turn 递增', async () => {
  const id = 'queue-bot'
  await writeUserBot(id, { name: 'QueueBot', maxSteps: 2 })
  const gate = createGate()
  // 第一条挂起，确保第二条只能排队
  const llm = await startLlm(index => index === 0
    ? { content: '第1轮回复', hold: gate.promise }
    : { content: '第2轮回复' })
  const manager = createManager(llm)
  try {
    const entity = entityOf(id)
    const first = await manager.send(id, '第一条', 'user')
    assert.equal(first.turn, 1)
    await waitFor(async () => (await store.loadSessionMessages(entity)).length >= 1, 3000, '第一条落盘')

    const second = await manager.send(id, '第二条', 'user')
    assert.equal(second.turn, 2)

    // 第一条还没结束：第二条的用户消息不能提前写进会话
    let secondFinished = false
    const secondPromise = second.completion.then((result) => {
      secondFinished = true
      return result
    })
    await delay(80)
    assert.equal(secondFinished, false)
    const before = await readConversation(entity)
    assert.equal(before.messages.some(item => item.content === '第二条'), false)

    gate.release()
    const firstResult = await first.completion
    assert.equal(firstResult.status, 'completed')
    assert.equal(firstResult.content, '第1轮回复')
    const secondResult = await secondPromise
    assert.equal(secondResult.status, 'completed')
    assert.equal(secondResult.content, '第2轮回复')

    const conversation = await readConversation(entity)
    assert.deepEqual(conversation.messages.map(item => item.turn), [1, 1, 2, 2])
  } finally {
    gate.release()
    manager.dispose()
    await llm.stop()
  }
})

test('取消：cancelEntity 后 completion 为 cancelled，状态回到 idle', async () => {
  const id = 'cancel-bot'
  await writeUserBot(id, { name: 'CancelBot', maxSteps: 2 })
  const gate = createGate()
  const llm = await startLlm(() => ({ content: '不会返回', hold: gate.promise }))
  const manager = createManager(llm)
  try {
    const entity = entityOf(id)
    const { completion } = await manager.send(id, '取消我', 'user')
    await waitFor(() => store.getSessionStatus(entity) === 'running', 3000, '进入 running')

    await manager.cancelEntity(entity)
    const result = await completion
    assert.equal(result.status, 'cancelled')
    assert.ok(result.content.length > 0)
    assert.equal(store.getSessionStatus(entity), 'idle')
    assert.equal(manager.isBusy(entity), false)

    // 取消也落一轮：用户消息 + 失败的 assistant 消息
    const conversation = await readConversation(entity)
    assert.equal(conversation.messages.length, 2)
    assert.equal(conversation.messages[0].role, 'user')
    assert.equal(conversation.messages[0].content, '取消我')
    assert.equal(conversation.messages[1].role, 'assistant')
  } finally {
    gate.release()
    manager.dispose()
    await llm.stop()
  }
})

test('提问：onQuestion 触发，answer 后继续执行并以 completed 结束', async () => {
  const id = 'ask-bot'
  const toolsSource = `module.exports = { tools: [{
    name: 'ask_name',
    description: '询问名字',
    parameters: { type: 'object', properties: {} },
    async execute(_args, ctx) {
      return JSON.stringify(await ctx.askUser([{ question: '你的名字？', type: 'text' }]))
    },
  }] }`
  await writeUserBot(id, { name: 'AskBot', tools: ['ask_name'], maxSteps: 3 }, { tools: toolsSource })
  // 第一次请求发起工具调用，第二次拿到工具结果后给出最终回复
  const llm = await startLlm(index => index === 0
    ? { toolCall: { id: 'call-ask', name: 'ask_name', args: {} } }
    : { content: '完成' })
  let deliver: (value: { questionId: string; questions: AgentQuestion[] }) => void = () => undefined
  const questionSeen = new Promise<{ questionId: string; questions: AgentQuestion[] }>((resolve) => {
    deliver = resolve
  })
  const manager = createManager(llm, {
    onQuestion: (_entity, questionId, questions) => deliver({ questionId, questions }),
  })
  try {
    const entity = entityOf(id)
    const { completion } = await manager.send(id, '开始', 'user')
    const seen = await withTimeout(questionSeen, 5000, '等待提问超时')
    assert.equal(seen.questions.length, 1)
    assert.equal(seen.questions[0].question, '你的名字？')

    assert.equal(manager.answer('missing-question', []), false)
    assert.equal(manager.answer(seen.questionId, [['老大']]), true)
    // 同一个提问不能回答两次
    assert.equal(manager.answer(seen.questionId, [['重复']]), false)

    const result = await completion
    assert.equal(result.status, 'completed')
    assert.equal(result.content, '完成')

    // 工具结果进入第二次请求
    assert.equal(llm.requests.length, 2)
    assert.match(JSON.stringify(llm.requests[1]), /老大/)

    const conversation = await readConversation(entity)
    // user + 带工具步骤的 assistant + 最终 assistant
    assert.equal(conversation.messages.length, 3)
    assert.equal(conversation.messages[0].content, '开始')
    assert.equal(conversation.messages[2].content, '完成')
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('Bot 数据目录：ctx.bot.dataDir 指向 bots/<id>/data', async () => {
  const id = 'data-bot'
  const toolsSource = `const fs = require('node:fs')
const path = require('node:path')
module.exports = { tools: [{
  name: 'where',
  description: '记录数据目录',
  parameters: { type: 'object', properties: {} },
  async execute(_args, ctx) {
    fs.mkdirSync(ctx.bot.dataDir, { recursive: true })
    fs.writeFileSync(path.join(ctx.bot.dataDir, 'where.txt'), ctx.bot.dataDir, 'utf8')
    return ctx.bot.dataDir
  },
}] }`
  await writeUserBot(id, { name: 'DataBot', tools: ['where'], maxSteps: 3 }, { tools: toolsSource })
  const llm = await startLlm(index => index === 0
    ? { toolCall: { id: 'call-where', name: 'where', args: {} } }
    : { content: '完成' })
  const manager = createManager(llm)
  try {
    const { completion } = await manager.send(id, '记录', 'user')
    assert.equal((await completion).status, 'completed')

    const expected = paths.userBotDataDir(id)
    assert.match(expected, /bots[\\/]data-bot[\\/]data$/)
    assert.equal(existsSync(expected), true)
    assert.equal(await readFile(join(expected, 'where.txt'), 'utf8'), expected)
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('工具过程：后台执行时写盘后推送，结束与取消保留过程，不进入模型上下文', async () => {
  const id = 'progress-bot'
  await writeUserBot(id, { name: 'ProgressBot', tools: ['work'], maxSteps: 3 }, {
    tools: `const fs = require('node:fs')
const path = require('node:path')
module.exports = { tools: [{ name: 'work', description: '执行任务', parameters: {}, async execute(_args, ctx) {
  await ctx.reportProgress('阶段可见但不入模')
  while (!fs.existsSync(path.join(ctx.bot.dataDir, 'release'))) {
    ctx.signal.throwIfAborted()
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await ctx.reportProgress('执行验证完成')
  return '正式工具结果'
} }] }`,
  })
  const llm = await startLlm(index => index % 2 === 0
    ? { toolCall: { id: `work-${index}`, name: 'work' } }
    : { content: '完成' })
  const entries: SessionLogEntry[] = []
  const manager = createManager(llm, { onLog: (_entity, entry) => entries.push(entry) })
  const entity = entityOf(id)
  const isProgress = (entry: SessionLogEntry) => Boolean((entry.data as { toolProgress?: unknown })?.toolProgress)
  try {
    const { completion } = await manager.send(id, '工作', 'agent', { delegationId: 'progress-delegation' })
    await waitFor(() => entries.some(isProgress), 3000, '工具未结束前收到过程')
    assert.equal(store.getSessionStatus(entity), 'running')
    const logs = await sessionLog.readSessionLogs(entity, 100)
    assert.ok(logs.some(entry => isProgress(entry) && entry.message.includes('阶段可见但不入模')))
    const progressData = entries.find(isProgress)!.data as { toolProgress: { id: string; sessionId: string } }
    assert.equal(progressData.toolProgress.id, 'work-0')
    assert.equal(progressData.toolProgress.sessionId, store.activeSessionId(entity))
    await writeFile(join(paths.userBotDataDir(id), 'release'), '继续', 'utf8')
    assert.equal((await completion).status, 'completed')
    const stored = await store.loadSessionMessages(entity)
    const tool = stored.flatMap(message => message.toolEvents ?? []).find(event => event.id === 'work-0')!
    assert.match(tool.progress!, /阶段可见但不入模[\s\S]*执行验证完成/)
    assert.equal(tool.running, false)
    assert.doesNotMatch(JSON.stringify(llm.requests[1]), /阶段可见但不入模/)

    await rm(join(paths.userBotDataDir(id), 'release'))
    entries.length = 0
    const cancelled = await manager.send(id, '取消工作', 'user')
    await waitFor(() => entries.some(isProgress), 3000, '取消前收到过程')
    await manager.cancelEntity(entity)
    assert.equal((await cancelled.completion).status, 'cancelled')
    const after = await store.loadSessionMessages(entity)
    const cancelledTool = after.flatMap(message => message.toolEvents ?? []).find(event => event.id === 'work-2')!
    assert.match(cancelledTool.progress!, /阶段可见但不入模/)
    assert.equal(cancelledTool.running, false)
    assert.equal(cancelledTool.error, false, '用户取消的工具过程不显示失败状态')
  } finally {
    manager.dispose()
    await llm.stop()
  }
})

test('工具组：整组加载去重，逐个校验隐藏工具与白名单', async () => {
  const { registerLoadTools } = await import('../src/main/agent-runtime/tools/load-tools')
  const registry = new toolTypes.ToolRegistry()
  registry.registerGroup('example', '测试组', ['first', 'second'].map(name => ({
    name, description: name, parameters: {}, lazy: true, execute: async () => name,
  })))
  registry.registerGroup('restricted', '受限组', [
    { name: 'hidden', description: '', parameters: {}, lazy: true, botOnly: true },
    { name: 'user_only', description: '', parameters: {}, lazy: true, userTurnOnly: true },
  ])
  registerLoadTools(registry)
  const loaded: string[] = []
  const ctx = { sessionId: 'group', requestId: 'group', activateTools: (names: string[]) => { loaded.push(...names); return names } }
  assert.deepEqual(JSON.parse(String(await registry.execute('load_tools', { names: ['example', 'first'] }, ctx))), { loaded: ['first', 'second'] })
  assert.deepEqual(loaded, ['first', 'second'])
  const denied = JSON.parse(String(await registry.execute('load_tools', { names: ['example', 'restricted', 'missing'] }, {
    ...ctx, automaticTurn: true, allowedTools: ['load_tools', 'first'],
  })))
  assert.deepEqual(denied.loaded, ['first'])
  assert.deepEqual(denied.unknown, ['second', 'hidden', 'user_only', 'missing'])
})

test('工具组：Bot 白名单展开、上下文与自有工具 callTool 共用成员权限', async () => {
  await writeUserBot('group-bot', { name: 'GroupBot', tools: ['browser', 'browser_read', 'relay'], maxSteps: 3 }, {
    tools: `module.exports = { tools: [{ name: 'relay', description: '读取页面', parameters: {}, async execute(_args, ctx) {
      const content = await ctx.callTool('browser_read', {});
      try { await ctx.callTool('unassigned', {}); } catch (error) { return content + ':' + error.message; }
      throw new Error('不应授予组外工具');
    } }] }`,
  })
  const registry = new toolTypes.ToolRegistry()
  registry.registerGroup('browser', '浏览器测试组', [{ name: 'browser_read', description: '读取', parameters: {}, lazy: true, execute: async () => '页面正文' }])
  registry.register({ name: 'unassigned', description: '', parameters: {}, execute: async () => '禁止访问' })
  const llm = await startLlm(index => index === 0 ? { toolCall: { id: 'relay', name: 'relay', args: {} } } : { content: '完成' })
  const manager = makeManager(llm.url, {}, registry)
  try {
    const preview = await manager.previewContext('group-bot')
    assert.deepEqual(preview.tools.map(tool => tool.name), ['browser_read', 'relay'])
    const execution = await manager.send('group-bot', '读取', 'user')
    assert.equal((await execution.completion).status, 'completed')
    assert.match(JSON.stringify(llm.requests[1]), /页面正文:Bot 无权调用工具：unassigned/)
    assert.doesNotMatch(JSON.stringify(llm.requests[0].tools), /unassigned/)
  } finally {
    await manager.dispose()
    await llm.stop()
  }
})

test('Agent 浏览器：整组加载后截图进入下一次请求，导航清除旧图，历史只存文字', async () => {
  const { AgentRuntime } = await import('../src/main/agent-runtime/agent/runtime')
  const { registerBrowserTools } = await import('../src/main/agent-runtime/tools/browser-tools')
  const { registerLoadTools } = await import('../src/main/agent-runtime/tools/load-tools')
  const registry = new toolTypes.ToolRegistry()
  registerBrowserTools(registry)
  registerLoadTools(registry)
  // 只替换外部浏览器动作，真实运行 Agent 的加载、请求、截图与落盘链路。
  const imageData = 'cGFyYWxsYXgtYnJvd3Nlci1pbWFnZQ=='
  registry.register({ ...registry.get('browser_screenshot')!, execute: async () => ({ text: '页面截图', image: { mediaType: 'image/jpeg', data: imageData } }) })
  registry.register({ ...registry.get('browser_navigate')!, execute: async () => '已导航' })
  const llm = await startLlm(index => {
    if (index === 0) return { toolCall: { id: 'load', name: 'load_tools', args: { names: ['browser'] } } }
    if (index === 1) return { toolCall: { id: 'shot', name: 'browser_screenshot', args: {} } }
    if (index === 2) return { toolCall: { id: 'navigate', name: 'browser_navigate', args: { url: 'about:blank' } } }
    return { content: '完成' }
  })
  const runtime = new AgentRuntime(registry)
  const events: unknown[] = []
  try {
    const { buildSystemInfoBlock } = await import('../src/main/agent-runtime/services/system-info')
    const systemInfo = await buildSystemInfoBlock()
    const preview = await runtime.previewMessages('agent', { url: llm.url, apiKey: 'test', model: 'test' })
    assert.equal(preview.filter(message => message.role === 'system' && message.content === systemInfo).length, 1)
    await store.ensureSession({ kind: 'agent' })
    assert.equal(await runtime.chat('agent', '检查页面', [], { url: llm.url, apiKey: 'test', model: 'test' }, (type, payload) => events.push({ type, payload }), new AbortController().signal), '完成')
    const messages = llm.requests[0].messages as Array<{ role: string; content: unknown }>
    assert.equal(messages.filter(message => message.role === 'system' && message.content === systemInfo).length, 1)
    assert.doesNotMatch(JSON.stringify(llm.requests[0].tools), /browser_screenshot/)
    assert.match(JSON.stringify(llm.requests[1].tools), /browser_connect/)
    assert.match(JSON.stringify(llm.requests[2].messages), new RegExp(imageData))
    assert.doesNotMatch(JSON.stringify(llm.requests[3].messages), new RegExp(imageData))
    assert.doesNotMatch(JSON.stringify(await store.loadSessionMessages({ kind: 'agent' })), new RegExp(imageData))
    assert.doesNotMatch(JSON.stringify(events), new RegExp(imageData))
  } finally {
    runtime.reset('agent')
    await llm.stop()
  }
})

test('工具白名单：执行层拒绝未授权工具', async () => {
  const registry = new toolTypes.ToolRegistry()
  let called = false
  registry.register({
    name: 'write',
    description: '',
    parameters: {},
    execute: async () => {
      called = true
      return 'ok'
    },
  })
  await assert.rejects(
    registry.execute('write', {}, { sessionId: 'bot', requestId: '1', allowedTools: ['read'] }),
    /无权调用/,
  )
  assert.equal(called, false)
  assert.equal(
    await registry.execute('write', {}, { sessionId: 'bot', requestId: '1', allowedTools: ['write'] }),
    'ok',
  )
})

test('工具白名单：未知工具、主 Agent 专属工具与共享重名在任务启动时失败', async () => {
  await writeUserBot('unknown-tool-bot', { name: 'UnknownToolBot', tools: ['nope'] })
  await writeUserBot('main-only-bot', { name: 'MainOnlyBot', tools: ['delegate_to_bot'] })
  await writeUserBot('conflict-bot', { name: 'ConflictBot', tools: ['write'] }, {
    tools: `module.exports = { tools: [{ name: 'write', description: 'x', parameters: { type: 'object', properties: {} }, async execute() { return 'x' } }] }`,
  })

  // send 只负责排队；工具校验在任务启动时执行，失败通过 completion 返回
  const pushed: StoredMessage[] = []
  const manager = makeManager('http://127.0.0.1:1/v1', {
    onMessage: (_entity, message) => pushed.push(message),
  })
  try {
    const unknown = await manager.send('unknown-tool-bot', 'x', 'user')
    assert.equal((await unknown.completion).status, 'failed')
    assert.match((await unknown.completion).content, /未知工具/)
    assert.equal(pushed.at(-1)?.role, 'assistant')
    assert.match(pushed.at(-1)?.content ?? '', /任务失败：.*未知工具/)

    const mainOnly = await manager.send('main-only-bot', 'x', 'user')
    assert.match((await mainOnly.completion).content, /主 Agent 专属/)

    // send 入口本身的前置校验仍然直接抛错
    await assert.rejects(manager.send('no-such-bot', 'x', 'user'), /找不到 Bot/)
    await assert.rejects(manager.send('unknown-tool-bot', '   ', 'user'), /不能为空/)
  } finally {
    manager.dispose()
  }

  // 自有工具与共享工具重名同样在任务启动时失败
  const registry = new toolTypes.ToolRegistry()
  registry.register({ name: 'write', description: '', parameters: {}, execute: async () => 'shared' })
  const conflictManager = makeManager('http://127.0.0.1:1/v1', {}, registry)
  try {
    const conflict = await conflictManager.send('conflict-bot', 'x', 'user')
    assert.match((await conflict.completion).content, /重名/)
  } finally {
    conflictManager.dispose()
  }
})

test('用户 Bot：目录扫描、工具加载与规范默认路径', async () => {
  const id = 'term-keeper'
  const dir = await writeUserBot(id, {
    name: 'TermKeeper',
    tag: '术语',
    description: '按术语表翻译',
    tools: ['read', 'lookup_term'],
    notifyAgent: false,
    maxSteps: 4,
    timeoutMs: 30_000,
  }, {
    rules: '按术语表翻译。\n',
    tools: `
module.exports = { tools: [{
  name: 'lookup_term',
  description: '查询术语',
  parameters: { type: 'object', properties: { term: { type: 'string' } } },
  async execute(args) { return { term: args.term, translation: '术语-' + args.term } },
}] }
`,
  })

  const catalog = await loader.loadBotCatalog()
  const botModule = catalog.modules.find(item => item.definition.id === id)
  assert.ok(botModule)
  assert.equal(botModule.definition.source, 'user')
  assert.equal('notifyAgent' in botModule.definition, false)
  assert.deepEqual(catalog.errors, [])

  // 当前 id、显示名和标签都能命中
  assert.equal((await service.findBot(id))?.id, id)
  assert.equal((await service.findBot('TermKeeper'))?.id, id)
  assert.equal((await service.findBot('术语'))?.id, id)

  const tools = await loader.loadBotTools(botModule.definition)
  const lookup = tools.find(tool => tool.name === 'lookup_term')
  assert.ok(lookup)
  assert.deepEqual(
    await lookup.execute({ term: 'API' }, {
      sessionId: 's',
      requestId: 'r',
      bot: { id, dataDir: paths.userBotDataDir(id) },
      callTool: async () => undefined,
    }),
    { term: 'API', translation: '术语-API' },
  )

  // 用户 Bot 的默认规范就是定义目录里的 rules.md，补充文件在同一个目录
  const snapshot = await rules.readBotRules(id)
  assert.equal(snapshot.defaultContent, '按术语表翻译。')
  assert.equal(snapshot.customContent, '')
  assert.equal(snapshot.content, '按术语表翻译。')
  assert.equal(snapshot.path, paths.botCustomRulesFile(id))
  assert.equal(dir, join(home, 'bots', id))
})

test('用户 Bot：非法定义与内置 id 重名被隔离', async () => {
  await mkdir(join(home, 'bots', 'broken'), { recursive: true })
  await writeFile(join(home, 'bots', 'broken', 'bot.json'), '{ not json', 'utf8')
  await mkdir(join(home, 'bots', 'missing-tools'), { recursive: true })
  await writeFile(join(home, 'bots', 'missing-tools', 'bot.json'), JSON.stringify({
    name: 'MissingTools',
    interactionType: 'task',
    agentVisible: true, tag: '测试', description: '缺少 tools',
  }), 'utf8')
  await writeUserBot('lingo', { name: 'FakeLingo', tag: '翻译' })

  const catalog = await loader.loadBotCatalog()
  assert.ok(catalog.errors.some(error => error.id === 'broken'))
  assert.ok(catalog.errors.some(error => error.id === 'missing-tools' && /tools 不能为空/.test(error.message)))
  assert.ok(catalog.errors.some(error => error.id === 'lingo' && /重名/.test(error.message)))
  const translate = catalog.modules.filter(module => module.definition.id === 'lingo')
  assert.equal(translate.length, 1)
  assert.equal(translate[0].definition.source, 'builtin')
})

test('用户 Bot：工具定义校验与按内容热更新', async () => {
  const id = 'hot-bot'
  const dir = await writeUserBot(id, { name: 'HotBot', tag: '热更新', tools: ['ping'], maxSteps: 2 }, {
    tools: `module.exports = { tools: [{ name: 'ping', description: 'pong', parameters: { type: 'object', properties: {} }, async execute() { return 'v1' } }] }`,
  })

  const definition = (await loader.loadBotCatalog()).modules
    .find(item => item.definition.id === id)?.definition
  assert.ok(definition)
  const context = {
    sessionId: 's',
    requestId: 'r',
    bot: { id, dataDir: paths.userBotDataDir(id) },
    callTool: async () => undefined,
  }

  const first = await loader.loadBotTools(definition)
  assert.equal(await first[0].execute({}, context), 'v1')

  // 内容变化 → 新 hash 副本 → 绕开模块缓存重新加载
  await writeFile(join(dir, 'tools.js'), `module.exports = { tools: [{ name: 'ping', description: 'pong', parameters: { type: 'object', properties: {} }, async execute() { return 'v2' } }] }`, 'utf8')
  const second = await loader.loadBotTools(definition)
  assert.equal(await second[0].execute({}, context), 'v2')

  // 非法工具定义：execute 不是函数
  await writeFile(join(dir, 'tools.js'), `module.exports = { tools: [{ name: 'ping', description: 'x', parameters: {}, execute: 1 }] }`, 'utf8')
  await assert.rejects(loader.loadBotTools(definition), /execute 必须是函数/)
})

test('CLI 直连：两种代理无模型调用、默认桌面、续会话和正文落盘', async () => {
  const desktop = join(home, 'Desktop')
  await mkdir(desktop, { recursive: true })
  const messages: StoredMessage[] = []
  const manager = bindTaskFixture(new managerModule.BotManager({
    registry: new toolTypes.ToolRegistry(),
    getConfig: async () => { throw new Error('直连不应读取模型配置') },
    onStatus: () => undefined, onQuestion: () => undefined, onProgress: () => undefined,
    onMessage: (_entity, message) => { if (message.role === 'assistant') messages.push(message) },
    onDelegationComplete: () => undefined,
  }))
  try {
    for (const botId of ['codex', 'claude']) {
      const dataDir = paths.userBotDataDir(botId)
      await mkdir(dataDir, { recursive: true })
      const { capture, journal } = await createCliFixture(dataDir, botId)
      const events: Array<{ type: string; payload: Record<string, unknown> }> = []
      const prompt = '  中文任务🙂\n"原样转发" & echo %PATH%  '
      const first = await manager.send(botId, prompt, 'user', { onEvent: (type, payload) => events.push({ type, payload }) })
      assert.equal((await first.completion).status, 'completed')
      assert.equal((await capture()).prompt, prompt)
      assert.equal((await capture()).cwd, desktop)
      const desktopPid = (await capture()).pid
      const saved = (await store.loadSessionMessages(entityOf(botId))).filter(item => item.role === 'assistant')
      assert.equal(saved.length, 1)
      assert.equal(saved[0].content, '完整答复\n\n**中文结果**')
      assert.equal(saved[0].toolEvents, undefined, 'CLI 直连不生成 Parallax 工具步骤')
      assert.ok(events.every(item => !item.type.startsWith('tool.')), 'CLI 直连不发送工具事件')
      const module = await service.findBotModule(botId)
      assert.deepEqual(module?.definition.tools, [])
      assert.deepEqual(module?.tools, [])
      assert.ok(messages.some(item => item.id === saved[0].id), '正式消息应推送到对话记录')
      assert.equal(events.filter(item => item.type === 'llm.token').map(item => item.payload.text).join(''), saved[0].content)
      if (botId === 'codex') {
        const logs = await sessionLog.readSessionLogs(entityOf(botId))
        assert.ok(logs.some(item => item.kind === 'notice' && item.message.includes('正在检查中文项目')))
        assert.ok(logs.every(item => !item.data || !Object.hasOwn(item.data, 'toolProgress')), 'CLI 过程不得伪装成工具过程')
      }
      const next = await manager.send(botId, '继续', 'user')
      assert.equal((await next.completion).status, 'completed')
      assert.equal((await capture()).pid, desktopPid)
      assert.equal((await journal()).filter(item => item.type === 'spawn').length, 1)
      const attachmentPath = join(paths.sessionDir(entityOf(botId), store.activeSessionId(entityOf(botId))!), 'attachments', '中文.txt')
      await mkdir(join(attachmentPath, '..'), { recursive: true })
      await writeFile(attachmentPath, '附件内容', 'utf8')
      const attached = await manager.send(botId, '查看附件', 'user', {
        storedAttachments: [{ id: 'attachment', fileName: '中文.txt', mimeType: 'text/plain', localPath: 'attachments/中文.txt' }],
      })
      assert.equal((await attached.completion).status, 'completed')
      assert.equal((await capture()).prompt, `查看附件\n\n附件本地路径：\n中文.txt：${attachmentPath}`)
      const preview = await manager.previewContext(botId)
      assert.equal(preview.tools.length, 0)
      assert.ok(preview.messages.every(item => item.role !== 'system'))
      assert.deepEqual(preview.cliRequests?.at(-1), { turn: attached.turn, cwd: desktop, prompt: (await capture()).prompt }, '执行结束后仍保存真实目录与包含附件路径的完整输入')
      const savedInput = (await store.loadSessionMessages(entityOf(botId))).find(item => item.role === 'user' && item.turn === attached.turn)
      assert.deepEqual(savedInput?.cliRequest, { cwd: desktop, prompt: (await capture()).prompt })
      const pending = await manager.send(botId, '等待取消', 'user')
      await waitFor(async () => (await capture()).prompt === '等待取消', 3000, 'CLI 开始等待')
      await manager.cancelEntity(entityOf(botId))
      assert.equal((await pending.completion).status, 'cancelled')
    }
  } finally {
    await manager.dispose()
  }
})

test('加载器：内置运行目录无 bot.json 不报错，用户目录有定义文件缺 bot.json 报错', async () => {
  // 内置 Bot 的用户目录只放运行数据 / 补充规范，不得被当成写坏的用户 Bot
  await mkdir(join(home, 'bots', 'lingo', 'data'), { recursive: true })
  await writeFile(join(home, 'bots', 'lingo', 'data', 'keep.txt'), 'x', 'utf8')
  await writeFile(join(home, 'bots', 'lingo', 'rules.custom.md'), '用户补充', 'utf8')
  // 纯数据目录也应静默跳过
  await mkdir(join(home, 'bots', 'just-data', 'data'), { recursive: true })
  await writeFile(join(home, 'bots', 'just-data', 'data', 'x.txt'), 'x', 'utf8')
  // 有定义文件迹象但没有 bot.json → 报错
  await mkdir(join(home, 'bots', 'orphan'), { recursive: true })
  await writeFile(join(home, 'bots', 'orphan', 'tools.js'), 'module.exports = { tools: [] }', 'utf8')
  await mkdir(join(home, 'bots', 'orphan-background'), { recursive: true })
  await writeFile(join(home, 'bots', 'orphan-background', 'background.js'), 'exports.setup = () => {}', 'utf8')
  // 非法目录名
  await mkdir(join(home, 'bots', 'Bad_Name'), { recursive: true })
  await writeFile(join(home, 'bots', 'Bad_Name', 'bot.json'), '{}', 'utf8')

  const catalog = await loader.loadBotCatalog()
  assert.equal(catalog.errors.some(error => error.id === 'lingo'), false)
  assert.equal(catalog.errors.some(error => error.id === 'just-data'), false)
  assert.ok(catalog.errors.some(error => error.id === 'orphan' && /缺少 bot.json/.test(error.message)))
  assert.ok(catalog.errors.some(error => error.id === 'orphan-background' && /缺少 bot.json/.test(error.message)))
  assert.ok(catalog.errors.some(error => error.id === 'Bad_Name' && /目录名/.test(error.message)))
  // 内置 lingo 仍只有一份
  assert.equal(catalog.modules.filter(item => item.definition.id === 'lingo').length, 1)
})

test('任务协议：字段必填，不可见 Bot 不注入 Agent 清单，用户仍可调用', async () => {
  const dir = await writeUserBot('hidden-bot', { name: 'HiddenBot' })
  const file = join(dir, 'bot.json')
  const definition = JSON.parse(await readFile(file, 'utf8'))
  definition.agentVisible = false
  await writeFile(file, JSON.stringify(definition), 'utf8')
  const bot = await service.findBot('hidden-bot')
  assert.ok(bot)
  assert.equal(bot.agentVisible, false)
  const { buildBotCatalogBlock } = await import('../src/main/agent-runtime/agent/system-blocks')
  const block = buildBotCatalogBlock(await service.loadBots())
  assert.ok(!block.includes('hidden-bot'))
  assert.ok(!block.includes('lingo'))
  assert.ok(block.includes('forge'))
  assert.equal((await botCards.listBotCards()).find(card => card.id === bot.id)?.agentVisible, false)
  delete definition.interactionType
  await writeFile(file, JSON.stringify(definition), 'utf8')
  assert.ok((await loader.loadBotCatalog()).errors.some(error => error.id === bot.id && error.message.includes('interactionType')))
  definition.interactionType = 'task'
  delete definition.agentVisible
  await writeFile(file, JSON.stringify(definition), 'utf8')
  assert.ok((await loader.loadBotCatalog()).errors.some(error => error.id === bot.id && error.message.includes('agentVisible')))
})

test('持久任务：同 Bot 多任务隔离、冷启动重载、继续原上下文与删除', async () => {
  await writeUserBot('task-bot')
  const bot = await service.findBot('task-bot')
  assert.ok(bot)
  const first = await store.createBotExecution(bot, '任务甲')
  const second = await store.createBotExecution(bot, '任务乙')
  const llm = await startLlm(() => ({ content: '独立回复' }))
  let manager = createManager(llm)
  try {
    await (await manager.send(bot.id, '甲的专属内容', 'user', { entity: first })).completion
    await (await manager.send(bot.id, '乙的专属内容', 'user', { entity: second })).completion
    assert.ok(!JSON.stringify(llm.requests[1]).includes('甲的专属内容'))
    const firstSession = store.activeSessionId(first)
    store.setSessionStatus(first, 'running')
    await manager.dispose()
    store.resetSessionMemoryForTest()
    assert.equal(store.activeSessionId(first), null)
    const restored = await store.listBotTasks()
    assert.equal(restored.length, 2)
    assert.ok(restored.every(task => task.status === 'idle'))
    assert.equal(store.activeSessionId(first), firstSession)
    assert.equal((await store.loadSessionMessages(first))[0].content, '甲的专属内容')
    const meta = JSON.parse(await readFile(join(paths.sessionEntityDir(first), 'task.json'), 'utf8'))
    assert.equal('status' in meta.task, false)
    manager = createManager(llm)
    const next = await manager.send(bot.id, '继续甲', 'user', { entity: first })
    assert.equal(next.turn, 2)
    await next.completion
    assert.ok(JSON.stringify(llm.requests[2]).includes('甲的专属内容'))
    assert.ok(!JSON.stringify(llm.requests[2]).includes('乙的专属内容'))
    await store.deleteBotTask(first)
    assert.equal(existsSync(paths.sessionEntityDir(first)), false)
    assert.equal((await store.listBotTasks()).length, 1)
    if (first.kind === 'bot') await assert.rejects(store.botTaskEntity(first.taskId!), /不存在/)
  } finally { await manager.dispose(); await llm.stop() }
})

test('CLI 持久任务：清空仍生效，重启重读任务并转发已存历史', async () => {
  const { createAgentService } = await import('../src/main/agent-runtime/service')
  await mkdir(join(home, 'Desktop'), { recursive: true })
  const events: import('../src/shared/agent-protocol').AgentServerMessage[] = []
  let runtime = createAgentService({ onEvent: event => events.push(event), getLlmConfig: async () => null })
  let sequence = 0
  const send = async (key: string, text: string) => {
    const requestId = `task-cli-${++sequence}`
    runtime.send({ type: 'chat.start', requestId, sessionId: key, payload: { message: text } })
    await waitFor(() => events.some(event => event.requestId === requestId && event.type === 'agent.done'), 5000, '任务 CLI 完成')
  }
  try {
    for (const botId of ['codex', 'claude']) {
      const { capture, journal } = await createCliFixture(paths.userBotDataDir(botId), botId)
      const entity = await runtime.prepareBot(botId, '持续任务')
      const key = entityKey(entity)
      assert.ok(entity.kind === 'bot' && entity.taskId)
      await send(key, '第一轮保存内容')
      const firstPid = (await capture()).pid
      await send(key, '同一任务继续')
      assert.equal((await capture()).pid, firstPid)
      assert.equal((await runtime.contextSnapshot(key)).messages[0].cliCwd, join(home, 'Desktop'))
      await runtime.clearSession(key)
      assert.equal((await runtime.contextSnapshot(key)).messages.length, 0)
      assert.ok(events.some(event => event.type === 'session.cleared' && event.sessionId === key))
      await send(key, '重启前保存内容')
      const saved = await runtime.sessionSnapshot(key)
      const beforeRestart = (await capture()).pid
      await runtime.dispose()
      store.resetSessionMemoryForTest()
      runtime = createAgentService({ onEvent: event => events.push(event), getLlmConfig: async () => null })
      const restored = await runtime.sessionSnapshot(key)
      assert.equal(restored.sessionId, saved.sessionId)
      assert.deepEqual(restored.messages, saved.messages)
      await send(key, '重启后继续')
      assert.notEqual((await capture()).pid, beforeRestart)
      assert.match((await capture()).prompt, /重启前保存内容/)
      assert.match((await capture()).prompt, /完整答复/)
      assert.match((await capture()).prompt, /重启后继续/)
      assert.ok((await journal()).every(frame => frame.method !== 'thread/resume'))
      assert.ok(!(await capture()).args.includes('--resume'))
      const context = await runtime.contextSnapshot(key)
      assert.equal(context.messages.filter(message => message.role === 'user').at(-1)?.text, (await capture()).prompt)
      const pendingId = `delete-running-${botId}`
      runtime.send({ type: 'chat.start', requestId: pendingId, sessionId: key, payload: { message: '等待取消' } })
      await waitFor(async () => (await capture()).prompt === '等待取消', 3000, '删除前 CLI 已在执行')
      await runtime.deleteTask(entity.taskId)
      assert.equal((await runtime.listTasks()).some(task => task.id === entity.taskId), false)
      await waitFor(() => events.some(event => event.requestId === pendingId && event.type === 'agent.done'), 3000, '删除时执行已取消')
      await delay(60)
      assert.equal(existsSync(paths.sessionEntityDir(entity)), false, '晚到写入不得重建已删除任务')
    }
  } finally { await runtime.dispose() }
})

test('资讯直聊和后台共用会话，停止与清空不创建任务', async () => {
  const llm = await startLlm(() => ({ content: '收到' }))
  const registry = new toolTypes.ToolRegistry()
  for (const name of ['web_search', 'web_fetch', 'send_notification', 'ask_user_question']) {
    registry.register({ name, description: '测试替身', parameters: {}, execute: async () => assert.fail(name) })
  }
  const manager = makeManager(llm.url, {}, registry)
  try {
    const first = await manager.send('news', '订阅科技资讯', 'user')
    const result = await first.completion
    assert.equal(result.status, 'completed', result.content)
    const next = await manager.send('news', '检查订阅', 'agent', { wakeAgent: false })
    assert.equal((await next.completion).status, 'completed')
    assert.equal(next.turn, 2)
    assert.ok(JSON.stringify(llm.requests[1]).includes('订阅科技资讯'))
    await manager.cancelEntity(next.entity)
    await manager.resetCli(next.entity)
    await store.clearSession(next.entity, 'manual')
    assert.deepEqual(await store.loadSessionMessages(next.entity), [])
    assert.deepEqual(await store.listBotTasks(), [])
  } finally { await manager.dispose(); await llm.stop() }
})
