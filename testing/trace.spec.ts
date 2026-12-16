/**
 * 请求报文（trace）的确定性检查：会话作用域落盘、脱敏、内联载荷省略、
 * 单条上限、错误合并与清空后换会话文件；数据根使用独立临时目录。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { SessionEntity } from '../src/shared/session'

let home = ''
let trace: typeof import('../src/main/agent-runtime/trace-log')
let logs: typeof import('../src/main/agent-runtime/session-log')
let store: typeof import('../src/main/storage/session-store')
let paths: typeof import('../src/main/storage/paths')

const agent: SessionEntity = { kind: 'agent' }
let agentSessionId = ''

before(async () => {
  // 所有数据模块必须在 PARALLAX_TEST_HOME 生效后再加载，否则 paths 会在真实用户目录上初始化
  home = await mkdtemp(join(tmpdir(), 'parallax-trace-test-'))
  process.env.PARALLAX_TEST_HOME = home
  trace = await import('../src/main/agent-runtime/trace-log')
  logs = await import('../src/main/agent-runtime/session-log')
  store = await import('../src/main/storage/session-store')
  paths = await import('../src/main/storage/paths')
})

beforeEach(async () => {
  await store.clearAllSessionsForTest()
  agentSessionId = await store.ensureSession(agent)
})

after(async () => {
  await store.clearAllSessionsForTest()
  await rm(home, { recursive: true, force: true })
})

const requestsFile = (entity: SessionEntity, id: string) => paths.sessionRequestsFile(entity, id)

async function rows(file: string): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(file, 'utf8').catch(() => '')
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

const request = {
  provider: 'openai' as const,
  url: 'https://example.com/v1/chat/completions',
  model: 'test-model',
}

test('NO_TRACE 不落盘', async () => {
  await trace.appendTraceRequest(trace.NO_TRACE, { ...request, body: { model: 'test-model' } })
  await trace.appendTraceReply(trace.NO_TRACE, {
    content: 'reply',
    toolCalls: [],
    usage: null,
    durationMs: 1,
  })
  assert.equal(existsSync(requestsFile(agent, agentSessionId)), false)
})

test('会话轨迹落 `sessions/chat/<id>/requests.jsonl`，带 entity/turn 并脱敏', async () => {
  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 7 }, {
    ...request,
    body: {
      model: 'test-model',
      password: 'secret',
      messages: [
        { role: 'user', content: '你好' },
        {
          role: 'user',
          content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
        },
      ],
    },
  })
  await trace.appendTraceReply({ kind: 'session', entity: agent, turn: 7 }, {
    content: '完整回复',
    toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
    usage: { inputTokens: 10, outputTokens: 2 },
    durationMs: 12,
  })

  const file = requestsFile(agent, agentSessionId)
  assert.equal(existsSync(file), true)
  const list = await rows(file)
  assert.equal(list.length, 2)
  assert.deepEqual(list.map((row) => row.type), ['request', 'reply'])
  assert.deepEqual(list.map((row) => row.turn), [7, 7])
  assert.deepEqual(list.map((row) => row.entity), ['agent', 'agent'])
  // 密钥字段不进轨迹
  assert.equal('apiKey' in list[0], false)
  const body = list[0].body as Record<string, unknown>
  assert.equal(body.password, '[redacted]')
  assert.match(JSON.stringify(body.messages), /内联载荷已省略/)
  assert.equal(list[1].content, '完整回复')
  assert.equal(list[1].durationMs, 12)
  assert.deepEqual(list[1].toolCalls, [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }])
})

test('内联 base64 载荷（data 字段）超长时省略', async () => {
  const payload = 'Q'.repeat(2000)
  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 1 }, {
    ...request,
    body: {
      messages: [
        { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: payload } }] },
      ],
    },
  })
  const raw = await readFile(requestsFile(agent, agentSessionId), 'utf8')
  assert.ok(!raw.includes(payload))
  assert.match(raw, /内联载荷已省略/)
})

test('单条记录超过 4MB 时保留元数据并标记 truncated', async () => {
  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 2 }, {
    ...request,
    body: { blob: 'x'.repeat(4 * 1024 * 1024 + 1024) },
  })
  const list = await rows(requestsFile(agent, agentSessionId))
  assert.equal(list.length, 1)
  assert.equal(list[0].truncated, true)
  assert.equal(typeof list[0].originalBytes, 'number')
  assert.ok((list[0].originalBytes as number) > 4 * 1024 * 1024)
  assert.equal(list[0].model, 'test-model')
  assert.match(String(list[0].body), /已省略/)
})

test('readSessionTrace 把 logs 里的 error 合并成 agent.error', async () => {
  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 5 }, {
    ...request,
    body: { model: 'test-model' },
  })
  await trace.appendTraceReply({ kind: 'session', entity: agent, turn: 5 }, {
    content: 'ok',
    toolCalls: [],
    usage: null,
    durationMs: 1,
  })
  await logs.appendSessionLog(agent, {
    kind: 'error',
    level: 'error',
    message: '模型调用失败',
    data: { turn: 5, code: 'LLM_REQUEST_ERROR' },
  })

  const list = await trace.readSessionTrace(agent)
  assert.deepEqual(list.map((row) => row.type), ['request', 'reply', 'agent.error'])
  const error = list[2]
  assert.equal(error.entity, 'agent')
  assert.equal(error.turn, 5)
  assert.equal(error.code, 'LLM_REQUEST_ERROR')
  assert.equal(error.message, '模型调用失败')
})

test('读取时丢弃历史轨迹里残留的 apiKey 字段', async () => {
  await appendFile(requestsFile(agent, agentSessionId), `${JSON.stringify({
    at: new Date().toISOString(),
    type: 'request',
    entity: 'agent',
    turn: 1,
    apiKey: 'sk-old…wxyz',
    body: {},
  })}\n`, 'utf8')

  const list = await trace.readSessionTrace(agent)
  assert.equal(list.some((row) => 'apiKey' in row), false)
  assert.equal(list.length, 1)
})

test('Bot 实体的轨迹写到 sessions/task/bot-<id>/<sessionId>/requests.jsonl', async () => {
  const entity: SessionEntity = { kind: 'bot', id: 'trace-bot' }
  const sessionId = await store.ensureSession(entity)
  await trace.appendTraceRequest({ kind: 'session', entity, turn: 2 }, {
    ...request,
    body: { model: 'test-model' },
  })
  const file = requestsFile(entity, sessionId)
  assert.match(file, /sessions[\\/]task[\\/]bot-trace-bot[\\/]/)
  const list = await rows(file)
  assert.equal(list.length, 1)
  assert.equal(list[0].entity, 'bot:trace-bot')
  assert.equal(list[0].turn, 2)
})

test('清空换会话后旧目录仍在，新轨迹从新文件开始', async () => {
  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 1 }, {
    ...request,
    body: { marker: '旧会话' },
  })
  const oldFile = requestsFile(agent, agentSessionId)
  assert.deepEqual((await rows(oldFile)).map((row) => row.turn), [1])

  const newSessionId = await store.clearSession(agent, 'manual')
  assert.notEqual(newSessionId, agentSessionId)
  const newFile = requestsFile(agent, newSessionId)
  assert.notEqual(newFile, oldFile)
  assert.equal(existsSync(oldFile), true)
  // 旧会话文件保持原样，不被新会话读取或截断
  assert.deepEqual((await rows(oldFile)).map((row) => row.turn), [1])

  await trace.appendTraceRequest({ kind: 'session', entity: agent, turn: 1 }, {
    ...request,
    body: { marker: '新会话' },
  })
  assert.deepEqual((await rows(newFile)).map((row) => row.turn), [1])
  assert.deepEqual((await rows(oldFile)).map((row) => row.turn), [1])

  // 当前会话只读新文件
  const current = await trace.readSessionTrace(agent)
  assert.equal(current.length, 1)
  assert.match(JSON.stringify(current[0].body), /新会话/)
})
