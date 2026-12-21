/** 旁路分析：验证模型请求、会话隔离与取消；数据仅写入独立临时目录。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('选区分析只请求一次模型，携带历史但不写入会话或触发回合事件', async () => {
  const home = await mkdtemp(join(tmpdir(), 'parallax-selection-'))
  process.env.PARALLAX_TEST_HOME = home
  const { createAgentService } = await import('../src/main/agent-runtime/service')
  const store = await import('../src/main/storage/session-store')
  const requests: Array<Record<string, any>> = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: '这是一次独立解释。' } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const events: unknown[] = []
  const service = createAgentService({
    onEvent: event => events.push(event),
    getLlmConfig: async () => ({ url: `http://127.0.0.1:${address.port}`, apiKey: 'local-test', model: 'local-test' }),
  })
  try {
    const entity = { kind: 'agent' as const }
    await store.ensureSession(entity)
    await store.appendSessionMessages(entity, [
      { id: 'u1', role: 'user', content: '本次讨论的是 Vue 的响应式。', turn: 1 },
      { id: 'a1', role: 'assistant', content: 'ref 用于保存响应式值。', turn: 1 },
    ])
    const before = await service.sessionSnapshot('agent')
    const context = await service.contextSnapshot('agent')
    const logs = await service.readLogs('agent')
    const trace = await service.readTrace('agent')
    const eventCount = events.length
    const text = ' ref\n响应式值 '
    assert.equal(await service.analyzeSelection('agent', text, new AbortController().signal), '这是一次独立解释。')
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].messages.at(-1), { role: 'user', content: `请解释以下内容：${text}` })
    assert.ok(requests[0].messages.some((message: any) => message.content === '本次讨论的是 Vue 的响应式。'))
    assert.ok(!requests[0].tools?.length)
    const question = '我想知道为什么：\n这里需要使用 ref？'
    assert.equal(await service.analyzeSelection('agent', text, new AbortController().signal, question), '这是一次独立解释。')
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[1].messages.at(-1), { role: 'user', content: `${question}\n\n选中内容：\n${text}` })
    assert.ok(!requests[1].tools?.length)
    assert.deepEqual(await service.contextSnapshot('agent'), context)
    assert.deepEqual(await service.sessionSnapshot('agent'), before)
    assert.deepEqual(await service.readLogs('agent'), logs)
    assert.deepEqual(await service.readTrace('agent'), trace)
    assert.equal(events.length, eventCount)
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(service.analyzeSelection('agent', '取消的分析', controller.signal))
    assert.equal(requests.length, 2)
    await assert.rejects(service.analyzeSelection('agent', '  ', new AbortController().signal), /选中/)
  } finally {
    service.dispose()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await store.clearAllSessionsForTest()
    const { closeMemoryStore } = await import('../src/main/agent-runtime/services/memory/memory-store')
    await closeMemoryStore()
    await rm(home, { recursive: true, force: true })
  }
})
