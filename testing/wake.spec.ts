/** 本机 LLM 替身验证真实 service/channel/runtime 的通知唤醒与取消链路。 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { AgentServerMessage } from '../src/shared/agent-protocol'
import type { AgentService } from '../src/main/agent-runtime/service'

type Call = { name: string; args: Record<string, unknown> }
type RequestBody = { messages: Array<{ role: string; content: string }>; tools: Array<{ function: { name: string } }> }
type Reply = { content?: string; calls?: Call[]; hold?: Promise<void> }
let home = ''
let serviceModule: typeof import('../src/main/agent-runtime/service')
let store: typeof import('../src/main/storage/session-store')

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'parallax-wake-test-'))
  process.env.PARALLAX_TEST_HOME = home
  serviceModule = await import('../src/main/agent-runtime/service')
  store = await import('../src/main/storage/session-store')
  for (const id of ['wake-one', 'wake-two']) {
    const dir = join(home, 'bots', id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'bot.json'), JSON.stringify({
      interactionType: 'task', agentVisible: true,
      name: id, tag: id, description: '唤醒测试', tools: ['notify_agent'], maxSteps: 4,
    }), 'utf8')
  }
})
beforeEach(async () => { await store.clearAllSessionsForTest() })
after(async () => {
  await store.clearAllSessionsForTest()
  const memory = await import('../src/main/agent-runtime/services/memory/memory-store')
  await memory.closeMemoryStore()
  await rm(home, { recursive: true, force: true })
})

const delay = (ms = 180) => new Promise<void>(resolve => setTimeout(resolve, ms))
let diagnostic = async () => ''
function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(10)
  }
  const details = await diagnostic()
  assert.fail(`等待唤醒测试条件超时\n${details}`)
}

async function fixture(respond: (kind: 'agent' | 'bot', index: number, body: RequestBody) => Reply) {
  const requests: { kind: 'agent' | 'bot'; body: RequestBody }[] = []
  const events: AgentServerMessage[] = []
  const counts = { agent: 0, bot: 0 }
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += String(chunk)
    const body = JSON.parse(raw) as RequestBody
    const kind = body.messages[0].content.startsWith('系统规则：') ? 'bot' : 'agent'
    requests.push({ kind, body })
    const result = respond(kind, counts[kind]++, body)
    if (result.hold) await result.hold
    if (res.destroyed) return
    const delta = result.calls
      ? { tool_calls: result.calls.map((call, index) => ({ index, id: `call-${counts[kind]}-${index}`, function: { name: call.name, arguments: JSON.stringify(call.args) } })) }
      : { content: result.content ?? '' }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const config = { url: `http://127.0.0.1:${addr.port}/v1/chat/completions`, apiKey: 'test', model: 'test' }
  const service: AgentService = serviceModule.createAgentService({ onEvent: event => events.push(event), getLlmConfig: async () => config })
  const start = (entity = 'agent', message = '@wake-one 检查页面') => service.send({ type: 'chat.start', requestId: 'user-turn', sessionId: entity, payload: { message, llm: config } })
  const done = () => until(() => events.some(event => event.type === 'agent.done' && event.requestId === 'user-turn'))
  const messages = async () => (await service.sessionSnapshot('agent')).messages
  diagnostic = async () => JSON.stringify({ counts, messages: await messages(), errors: events.filter(item => item.type === 'agent.error'), status: store.getSessionStatus({ kind: 'agent' }) })
  return {
    service, events, counts, requests, start, done, messages,
    stop: async () => {
      await service.dispose()
      await until(() => ['wake-one', 'wake-two'].every(id => store.getSessionStatus({ kind: 'bot', id }) === 'idle'))
      // 等取消后的落盘、通知与 runtime 独占队列收尾，再让下一用例清目录。
      await store.withEntityLock({ kind: 'agent' }, async () => undefined)
      await Promise.all(['agent', 'bot:wake-one', 'bot:wake-two'].map(key => service.readLogs(key)))
      await service.contextSnapshot('agent')
      await store.withEntityLock({ kind: 'agent' }, async () => undefined)
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

function delegate(botId = 'wake-one', wakeAgent?: boolean): Call {
  return { name: 'delegate_to_bot', args: { botId, task: '检查页面', ...(wakeAgent === undefined ? {} : { wakeAgent }) } }
}

test('一次性委托：成功、失败与取消只推一次消息卡结果，不通知或唤醒 Agent', async () => {
  const dir = join(home, 'bots', 'once-bot')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'bot.json'), JSON.stringify({
    name: 'OnceBot', tag: '一次性测试', description: '只显示一次结果', interactionType: 'stateless', agentVisible: true,
    tools: ['notify_agent'], maxSteps: 2,
  }), 'utf8')
  for (const outcome of ['completed', 'failed', 'cancelled'] as const) {
    await store.clearAllSessionsForTest()
    const held = gate()
    const f = await fixture((kind, index) => {
      if (kind === 'agent') return index === 0 ? { calls: [delegate('once-bot', true)] } : { content: '已交给 Bot' }
      if (outcome === 'failed') return { calls: [{ name: 'notify_agent', args: { message: '不得注入的中间消息', wakeAgent: true } }] }
      return { content: '只属于消息卡的结果', ...(outcome === 'cancelled' ? { hold: held.promise } : {}) }
    })
    try {
      f.start('agent', '@once-bot 检查页面'); await f.done()
      await until(() => f.counts.bot > 0)
      if (outcome === 'cancelled') f.service.send({ type: 'chat.cancel', requestId: 'cancel-once', sessionId: 'bot:once-bot' })
      await until(() => f.events.some(event => event.type === 'bot.result'))
      await delay()
      const results = f.events.filter(event => event.type === 'bot.result')
      assert.equal(results.length, 1)
      assert.equal((results[0].payload?.result as { status: string }).status, outcome)
      assert.equal(f.counts.agent, 2)
      assert.ok(!(await f.messages()).some(message => message.internalEvent))
      assert.ok(!JSON.stringify(await f.messages()).includes('只属于消息卡的结果'))
      assert.ok(!JSON.stringify(await f.service.contextSnapshot('agent')).includes('不得注入的中间消息'))
      assert.equal((await f.service.listTasks()).length, 0)
      const result = results[0].payload?.result as { executionId: string }
      const key = `run:once-bot:${result.executionId}`
      assert.ok((await f.service.readLogs(key)).length > 0)
      if (outcome !== 'cancelled') assert.ok((await f.service.readTrace(key)).length > 0)
    } finally { held.release(); await f.stop() }
  }
  await rm(dir, { recursive: true, force: true })
})

test('主 Agent 仅常驻六个工具，执行和业务工具可按需加载', async () => {
  const names = ['write', 'web_fetch', 'list_tasks']
  const f = await fixture((_, index) => index === 0
    ? { calls: [{ name: 'load_tools', args: { names } }] }
    : { content: '完成' })
  try {
    f.start('agent', '准备工具')
    await f.done()
    const tools = f.requests.map(r => r.body.tools.map(t => t.function.name).sort())
    assert.deepEqual(tools[0], ['ask_user_question', 'delegate_to_bot', 'list_memories', 'load_tools', 'read', 'web_search'])
    assert.deepEqual(tools[1], [...tools[0], ...names].sort())
    assert.ok(f.requests[0].body.messages.some(m => m.content.includes('wake-one：wake-one')))
  } finally { await f.stop() }
})

test('点名与委托意图仅由提示词约束，执行层不解析用户原文', async () => {
  for (const message of ['检查页面', '介绍 wake-one', '@wake-one 不要执行', '不要让 wake-one 检查', '@wake-two 检查页面']) {
    const f = await fixture((kind, index) => kind === 'agent' && index === 0 ? { calls: [delegate('wake-one', false)] } : { content: '完成' })
    try {
      f.start('agent', message)
      await f.done()
      await until(() => f.counts.bot === 1)
    } finally { await f.stop() }
  }
})

test('不可见 Bot 不进入清单，但执行层允许按 id 委托', async () => {
  const dir = join(home, 'bots', 'hidden-bot')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'bot.json'), JSON.stringify({
    name: 'HiddenBot', tag: '隐藏测试', description: '不注入清单', interactionType: 'task', agentVisible: false, tools: [],
  }), 'utf8')
  const f = await fixture((kind, index) => kind === 'agent' && index === 0
    ? { calls: [delegate('hidden-bot', false)] }
    : { content: '完成' })
  try {
    f.start('agent', '检查页面')
    await f.done()
    await until(() => f.counts.bot === 1)
    assert.ok(!f.requests[0].body.messages[0].content.includes('HiddenBot'))
  } finally { await f.stop(); await rm(dir, { recursive: true, force: true }) }
})

test('委托默认唤醒：通知仅保存一次，后台答复推送给界面', async () => {
  const bot = gate()
  const f = await fixture((kind, index) => kind === 'bot'
    ? { content: '页面正常', hold: bot.promise }
    : index === 0 ? { calls: [delegate()] } : { content: index === 1 ? '已委托' : '检查完成，页面正常' })
  try {
    f.start('agent', '请让 wake-one 检查页面'); await f.done(); bot.release()
    await until(async () => (await f.messages()).some(item => item.content === '检查完成，页面正常'))
    await until(() => f.events.some(event => event.type === 'session.message' && !event.requestId && (event.payload?.message as { content?: string })?.content === '检查完成，页面正常'))
    const messages = await f.messages()
    assert.equal(messages.filter(item => item.internalEvent).length, 1)
    assert.equal(messages.filter(item => item.role === 'user' && !item.internalEvent).length, 1)
    assert.equal(f.counts.agent, 3)
    assert.ok(f.events.some(event => event.type === 'session.message' && !event.requestId && (event.payload?.message as { content?: string })?.content === '检查完成，页面正常'))
    assert.ok(f.requests.filter(item => item.kind === 'agent').at(-1)?.body.messages.some(item => item.content.includes('页面正常')))
  } finally { bot.release(); await f.stop() }
})

test('wakeAgent=false 只存通知；用户直聊 Bot 不发送完成通知', async () => {
  const f = await fixture((kind, index) => kind === 'bot' ? { content: '完成' } : index === 0 ? { calls: [delegate('wake-one', false)] } : { content: '已委托' })
  try {
    f.start(); await f.done()
    try {
      await until(async () => (await f.messages()).some(item => item.internalEvent))
    } catch (error) {
      assert.fail(`${String(error)}\n${JSON.stringify(await f.messages())}\n${JSON.stringify(f.events.filter(item => item.type === 'agent.error'))}`)
    }
    await delay()
    assert.equal(f.counts.agent, 2)
    f.start('bot:wake-two')
    await until(() => f.events.some(event => event.type === 'agent.done' && event.sessionId?.startsWith('task:wake-two:')))
    assert.equal((await f.messages()).filter(item => item.internalEvent).length, 1)
  } finally { await f.stop() }
})

test('多个 Bot 同时结束时合并为一个唤醒回合', async () => {
  const bot = gate()
  const f = await fixture((kind, index) => kind === 'bot'
    ? { content: '检查完成', hold: bot.promise }
    : index === 0 ? { calls: [delegate(), delegate('wake-two')] } : { content: index === 1 ? '已委托' : '汇总完成' })
  try {
    f.start('agent', '@wake-one @wake-two 检查页面'); await f.done(); await until(() => f.counts.bot === 2); bot.release()
    await until(async () => (await f.messages()).some(item => item.content === '汇总完成'))
    await delay()
    assert.equal(f.counts.agent, 3)
    assert.equal((await f.messages()).filter(item => item.internalEvent).length, 2)
  } finally { bot.release(); await f.stop() }
})

test('Agent 等待用户回答时不唤醒，回答后的回合结束再处理通知', async () => {
  const bot = gate()
  const f = await fixture((kind, index) => {
    if (kind === 'bot') return { content: 'Bot 完成', hold: bot.promise }
    if (index === 0) return { calls: [delegate()] }
    if (index === 1) return { calls: [{ name: 'ask_user_question', args: { questions: [{ question: '继续吗？', type: 'text' }] } }] }
    return { content: index === 2 ? '收到回答' : '已处理 Bot 结果' }
  })
  try {
    f.start()
    await until(() => f.events.some(event => event.type === 'session.question'))
    bot.release(); await delay()
    assert.equal(f.counts.agent, 2)
    const question = f.events.find(event => event.type === 'session.question')!
    f.service.send({ type: 'user.answer', requestId: 'answer', sessionId: 'agent', payload: { questionId: String(question.payload?.questionId), answers: [['继续']] } })
    await until(() => f.events.some(event => event.type === 'session.message' && (event.payload?.message as { content?: string })?.content === '已处理 Bot 结果'))
    assert.ok((await f.messages()).some(item => item.content === '已处理 Bot 结果'))
    assert.equal(f.counts.agent, 4)
  } finally { bot.release(); await f.stop() }
})

for (const action of ['stop', 'clear'] as const) {
  test(`${action} 后旧委托的晚到结果不能重新唤醒 Agent`, async () => {
    const bot = gate()
    const f = await fixture((kind, index) => kind === 'bot'
      ? { content: '晚到结果', hold: bot.promise }
      : index === 0 ? { calls: [delegate()] } : { content: '已委托' })
    try {
      f.start(); await f.done()
      if (action === 'clear') await f.service.clearSession('agent')
      else f.service.send({ type: 'chat.cancel', requestId: 'background-stop', sessionId: 'agent' })
      bot.release()
      await until(() => f.events.some(event => event.type === 'session.changed' && event.sessionId?.startsWith('task:wake-one:') && event.payload?.status === 'idle'))
      await delay()
      assert.equal(f.counts.agent, 2)
      if (action === 'clear') assert.deepEqual(await f.messages(), [])
      else assert.equal((await f.messages()).filter(item => item.internalEvent).length, 1)
    } finally { bot.release(); await f.stop() }
  })
}

test('后台回合可以按实体停止，清空后旧回合的结束写入不污染新会话', async () => {
  const wake = gate()
  const f = await fixture((kind, index) => kind === 'bot' ? { content: '完成' }
    : index === 0 ? { calls: [delegate()] } : { content: '回复', ...(index === 2 ? { hold: wake.promise } : {}) })
  try {
    f.start(); await f.done(); await until(() => f.counts.agent === 3)
    f.service.send({ type: 'chat.cancel', requestId: 'background-stop', sessionId: 'agent' })
    await until(() => store.getSessionStatus({ kind: 'agent' }) === 'idle')
    await f.service.clearSession('agent')
    wake.release(); await delay()
    assert.deepEqual(await f.messages(), [])
    assert.equal(f.counts.agent, 3)
  } finally { wake.release(); await f.stop() }
})

test('自动回合开放委托工具并可派生委托', async () => {
  const f = await fixture((kind, index) => {
    if (kind === 'bot') return { content: '完成' }
    if (index === 0) return { calls: [delegate()] }
    if (index === 2) return { calls: [delegate('wake-two', false)] }
    return { content: index === 1 ? '已委托' : 'NO_ACTION' }
  })
  try {
    f.start(); await f.done()
    await until(() => f.counts.agent === 4)
    await until(() => f.counts.bot === 2)
    assert.ok(f.requests.filter(item => item.kind === 'agent')[2].body.tools.some(tool => tool.function.name === 'delegate_to_bot'))
  } finally { await f.stop() }
})

for (const wakeAgent of [false, true]) {
  test(`Bot 进度上报 wakeAgent=${wakeAgent} 独立于委托结束策略`, async () => {
    const bot = gate()
    const f = await fixture((kind, index) => {
      if (kind === 'bot') return index === 0
        ? { calls: [{ name: 'notify_agent', args: { message: '请处理进度', ...(wakeAgent ? { wakeAgent } : {}) } }] }
        : { content: '完成', hold: bot.promise }
      return index === 0 ? { calls: [delegate('wake-one', false)] } : { content: index === 1 ? '已委托' : '已处理进度' }
    })
    try {
      f.start(); await f.done()
      await until(async () => (await f.messages()).some(item => item.content.includes('进度：')))
      if (wakeAgent) await until(() => f.counts.agent === 3)
      else { await delay(); assert.equal(f.counts.agent, 2) }
      bot.release()
    } finally { bot.release(); await f.stop() }
  })
}

for (const outcome of ['failed', 'cancelled'] as const) {
  test(`委托${outcome}后仍按策略唤醒，排队任务取消也有结果通知`, async () => {
    const bot = gate()
    const f = await fixture((kind, index) => {
      if (kind === 'bot') return outcome === 'failed'
        ? { calls: [{ name: 'missing_tool', args: {} }] }
        : { content: '结束', hold: bot.promise }
      if (index === 0) return { calls: outcome === 'cancelled' ? [delegate(), delegate()] : [delegate()] }
      return { content: index === 1 ? '已委托' : '已处理异常结果' }
    })
    try {
      f.start(); await f.done()
      if (outcome === 'cancelled') f.service.send({ type: 'chat.cancel', requestId: 'stop-bot', sessionId: 'bot:wake-one' })
      await until(async () => (await f.messages()).some(item => item.content === '已处理异常结果'))
      const notices = (await f.messages()).filter(item => item.internalEvent)
      assert.equal(notices.length, outcome === 'cancelled' ? 2 : 1)
      assert.ok(notices.every(item => item.content.includes(outcome === 'failed' ? '失败' : '取消')))
      assert.equal(f.counts.agent, 3)
    } finally { bot.release(); await f.stop() }
  })
}

test('停止等待回答中的 Agent，同时丢弃已经排队的唤醒请求', async () => {
  const bot = gate()
  const f = await fixture((kind, index) => {
    if (kind === 'bot') return { content: '结果', hold: bot.promise }
    return index === 0 ? { calls: [delegate()] }
      : { calls: [{ name: 'ask_user_question', args: { questions: [{ question: '继续吗？', type: 'text' }] } }] }
  })
  try {
    f.start(); await until(() => f.events.some(event => event.type === 'session.question'))
    bot.release()
    await until(() => f.events.some(event => event.type === 'session.changed' && event.sessionId?.startsWith('task:wake-one:') && event.payload?.status === 'idle'))
    f.service.send({ type: 'chat.cancel', requestId: 'user-turn', sessionId: 'agent' })
    await until(async () => (await f.messages()).some(item => item.internalEvent))
    await delay()
    assert.equal(f.counts.agent, 2)
    assert.equal(store.getSessionStatus({ kind: 'agent' }), 'idle')
  } finally { bot.release(); await f.stop() }
})
