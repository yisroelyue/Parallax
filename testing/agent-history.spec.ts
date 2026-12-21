/** 历史会话恢复后通过真实运行时续聊；模型由本地 HTTP 服务替代，数据根独立隔离。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('恢复主会话重建上下文并续写原目录，切换失败与重复打开保持当前会话', async () => {
  const home = await mkdtemp(join(tmpdir(), 'parallax-history-'))
  process.env.PARALLAX_TEST_HOME = home
  const { createAgentService } = await import('../src/main/agent-runtime/service')
  const store = await import('../src/main/storage/session-store')
  const bodies: any[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    bodies.push(JSON.parse(body))
    res.setHeader('Content-Type', 'text/event-stream')
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '继续旧会话。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const config = { url: `http://127.0.0.1:${address.port}`, apiKey: 'local-test', model: 'local-test' }
  let finish: (event: any) => void = () => {}
  const events: any[] = []
  const service = createAgentService({ onEvent: event => { events.push(event); finish(event) }, getLlmConfig: async () => config })
  try {
    const entity = { kind: 'agent' as const }
    const first = await store.ensureSession(entity)
    await store.appendSessionMessages(entity, [{ id: 'original', role: 'user', content: '请记住本会话的代号是白鹭。', turn: 1 }])
    const second = await service.clearSession('agent')
    await store.appendSessionMessages(entity, [{ id: 'other', role: 'user', content: '这是另一条会话，不要混入。', turn: 1 }])
    await service.contextSnapshot('agent')
    assert.equal((await service.agentHistory()).length, 2)
    store.setSessionStatus(entity, 'waiting_user')
    await assert.rejects(service.restoreAgentSession(first), /停止/)
    store.setSessionStatus(entity, 'idle')
    await assert.rejects(service.restoreAgentSession('../invalid'))
    assert.equal(store.activeSessionId(entity), second)
    await service.restoreAgentSession(first)
    assert.equal(bodies.length, 0)
    const context = await service.contextSnapshot('agent')
    assert.ok(context.messages.some(message => message.text.includes('白鹭')))
    assert.ok(!context.messages.some(message => message.text.includes('不要混入')))
    const restoredCount = events.filter(event => event.type === 'session.restored').length
    assert.equal(restoredCount, 1)
    await service.restoreAgentSession(first)
    assert.equal(events.filter(event => event.type === 'session.restored').length, restoredCount)
    const done = new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('续聊未结束')), 10_000)
      finish = event => {
        if (event.requestId === 'continue' && ['agent.done', 'agent.error'].includes(event.type)) {
          clearTimeout(timeout)
          resolve(event)
        }
      }
    })
    service.send({ type: 'chat.start', requestId: 'continue', sessionId: 'agent', payload: { message: '继续刚才的话题', llm: config } })
    assert.equal((await done).type, 'agent.done')
    assert.equal(bodies.length, 1)
    assert.ok(JSON.stringify(bodies[0].messages).includes('白鹭'))
    assert.ok(!JSON.stringify(bodies[0].messages).includes('不要混入'))
    assert.equal(store.activeSessionId(entity), first)
    const messages = await store.loadSessionMessages(entity)
    assert.ok(messages.some(message => message.content === '继续旧会话。' && message.turn === 2))
    assert.equal((await service.readTrace('agent')).length, 2)
  } finally {
    await service.dispose()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await store.clearAllSessionsForTest()
    const { closeMemoryStore } = await import('../src/main/agent-runtime/services/memory/memory-store')
    await closeMemoryStore()
    await rm(home, { recursive: true, force: true })
  }
})
