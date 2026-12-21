/**
 * 会话存储（session-store）的确定性检查：创建、清空、追加/覆盖消息、
 * 会话 id 守卫、并发串行与测试清理；数据根使用独立临时目录。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { SessionEntity } from '../src/shared/session'
import { entityDirName, entityKey, parseEntityKey } from '../src/shared/session'
import type { StoredMessage } from '../src/shared/chat'
import type { BotDefinition } from '../src/shared/bot-protocol'

let home = ''
let store: typeof import('../src/main/storage/session-store')
let paths: typeof import('../src/main/storage/paths')

const agent: SessionEntity = { kind: 'agent' }

before(async () => {
  // 所有数据模块必须在 PARALLAX_TEST_HOME 生效后再加载，否则 paths 会在真实用户目录上初始化
  home = await mkdtemp(join(tmpdir(), 'parallax-session-test-'))
  process.env.PARALLAX_TEST_HOME = home
  store = await import('../src/main/storage/session-store')
  paths = await import('../src/main/storage/paths')
})

beforeEach(async () => {
  // 每个用例从空会话根开始：清目录的同时也清掉内存里的 active / status / 锁
  await store.clearAllSessionsForTest()
})

after(async () => {
  await store.clearAllSessionsForTest()
  await rm(home, { recursive: true, force: true })
})

async function readJsonFile<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T
}

function message(id: string, content: string, turn: number, role: StoredMessage['role'] = 'user'): StoredMessage {
  return { id, role, content, turn, at: Date.now() }
}

test('会话实体只接受 Agent 与合法 Bot，未知实体类型直接拒绝', () => {
  assert.deepEqual(parseEntityKey('agent'), agent)
  const bot: SessionEntity = { kind: 'bot', id: 'probe' }
  assert.deepEqual(parseEntityKey('bot:probe'), bot)
  assert.equal(entityKey(bot), 'bot:probe')
  assert.equal(entityDirName(bot), 'bot-probe')
  for (const key of ['room:probe', 'bot:', 'bot:../probe', 'bot:Probe', 'bot:probe:extra']) {
    assert.equal(parseEntityKey(key), null, `应拒绝无效实体：${key}`)
  }
})

test('主会话历史可冷启动恢复、沿用原目录并阻止旧会话晚写', async () => {
  const first = await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [message('history-u1', '之前讨论的中文问题', 1)])
  const second = await store.clearSession(agent, 'manual')
  await store.appendSessionMessages(agent, [message('history-u2', '另一条会话', 1)])
  store.resetSessionMemoryForTest()
  assert.equal(store.activeSessionId(agent), null)
  const items = await store.listAgentSessionHistory()
  assert.equal(items.length, 2)
  assert.equal(items.find(item => item.sessionId === first)?.title, '之前讨论的中文问题')
  await store.restoreAgentSession(first)
  assert.equal(store.activeSessionId(agent), first)
  assert.equal((await store.loadSessionMessages(agent))[0].content, '之前讨论的中文问题')
  await store.appendSessionMessages(agent, [message('late', '不应串入旧会话', 2)], second)
  assert.equal((await store.loadSessionMessages(agent)).length, 1)
  await store.appendSessionMessages(agent, [message('continued', '恢复后继续', 2)], first)
  assert.equal((await store.loadSessionMessages(agent)).length, 2)
  assert.deepEqual(await store.listSessionDirs(agent), [first, second].sort())
  const restoredMeta = await readJsonFile<import('../src/main/storage/session-store').SessionMeta>(paths.sessionMetaFile(agent, first))
  assert.equal(restoredMeta.endedAt, undefined)
})

test('历史恢复拒绝无效路径、损坏记录和忙碌会话，失败不改变活动指针', async () => {
  const first = await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [message('history', '有效历史', 1)])
  const current = await store.clearSession(agent, 'manual')
  for (const id of ['../outside', '', '20260101-000000-000']) {
    await assert.rejects(store.restoreAgentSession(id))
    assert.equal(store.activeSessionId(agent), current)
  }
  store.setSessionStatus(agent, 'running')
  await assert.rejects(store.restoreAgentSession(first), /停止/)
  store.setSessionStatus(agent, 'idle')
  await writeFile(paths.sessionConversationFile(agent, first), '{损坏', 'utf8')
  await assert.rejects(store.restoreAgentSession(first), /损坏/)
  assert.equal(store.activeSessionId(agent), current)
  assert.deepEqual(await store.listAgentSessionHistory(), [])
})

test('ensureSession 创建会话目录、meta 与空对话，重复调用复用同一 id', async () => {
  const id = await store.ensureSession(agent)
  assert.match(id, /^\d{8}-\d{6}-\d{3}/)

  // 同一实体再次 ensure 不新建目录
  assert.equal(await store.ensureSession(agent), id)
  assert.deepEqual(await store.listSessionDirs(agent), [id])

  const meta = await readJsonFile<{
    version: number
    id: string
    entity: SessionEntity
    startedAt: string
    endedAt?: string
  }>(paths.sessionMetaFile(agent, id))
  assert.equal(meta.version, 1)
  assert.equal(meta.id, id)
  assert.deepEqual(meta.entity, agent)
  assert.equal(typeof meta.startedAt, 'string')
  assert.equal(meta.endedAt, undefined)

  const conversation = await readJsonFile<{
    version: number
    sessionId: string
    messages: StoredMessage[]
  }>(paths.sessionConversationFile(agent, id))
  assert.equal(conversation.version, 1)
  assert.equal(conversation.sessionId, id)
  assert.deepEqual(conversation.messages, [])

  // 会话内固定子目录
  for (const dir of [
    paths.sessionAttachmentsDir(agent, id),
    paths.sessionFilesDir(agent, id),
    paths.sessionScreenshotsDir(agent, id),
    paths.sessionTmpDir(agent, id),
  ]) {
    assert.equal(existsSync(dir), true, `缺少目录：${dir}`)
  }

  assert.equal(store.activeSessionId(agent), id)
  assert.equal(store.getSessionStatus(agent), 'idle')
  assert.deepEqual(await store.loadSessionMessages(agent), [])

  const snapshot = await store.sessionSnapshot(agent)
  assert.equal(snapshot.sessionId, id)
  assert.deepEqual(snapshot.messages, [])
  assert.equal(snapshot.status, 'idle')
})

test('主对话、持续任务与一次性任务统一落盘到 sessions 分类目录，重置覆盖全部分类', async () => {
  const bot: BotDefinition = {
    id: 'probe', name: '测试', source: 'builtin', tag: '测试', description: '目录隔离测试',
    interactionType: 'task', agentVisible: true, tools: [], maxSteps: 1, timeoutMs: 1000,
  }
  const task = await store.createBotExecution(bot, '持续任务')
  const once = await store.createBotExecution({ ...bot, interactionType: 'stateless' }, '一次性任务')
  assert.ok(task.kind === 'bot' && task.taskId)
  assert.ok(once.kind === 'bot' && once.executionId)
  const cases: [SessionEntity, string][] = [
    [agent, join(home, 'sessions', 'chat')],
    [task, join(home, 'sessions', 'task', task.taskId)],
    [once, join(home, 'sessions', 'once', once.executionId)],
  ]
  for (const [entity, root] of cases) {
    assert.equal(paths.sessionEntityDir(entity), root)
    const id = await store.ensureSession(entity)
    assert.equal(existsSync(join(root, id, 'conversation.json')), true)
  }
  assert.equal(existsSync(join(home, 'tasks')), false)
  assert.equal(existsSync(join(home, 'bot-runs')), false)
  assert.equal(existsSync(join(home, 'sessions', 'agent')), false)
  await store.clearAllSessionsForTest()
  assert.equal(existsSync(join(home, 'sessions')), false)
  for (const [entity] of cases) assert.equal(store.activeSessionId(entity), null)
})

test('任务变更在持久化后通知，一次性执行不通知，取消订阅后不再通知', async () => {
  const bot: BotDefinition = {
    id: 'probe', name: '测试', source: 'builtin', tag: '测试', description: '任务通知测试',
    interactionType: 'task', agentVisible: true, tools: [], maxSteps: 1, timeoutMs: 1000,
  }
  const events: { entity: SessionEntity; deleted: boolean; persisted: boolean }[] = []
  const stop = store.onBotTasksChanged((entity, deleted) => {
    events.push({ entity, deleted, persisted: existsSync(join(paths.sessionEntityDir(entity), 'task.json')) })
  })
  try {
    const task = await store.createBotExecution(bot, '新任务')
    assert.deepEqual(events, [{ entity: task, deleted: false, persisted: true }])
    assert.equal((await store.listBotTasks()).length, 1)
    await store.createBotExecution({ ...bot, interactionType: 'stateless' }, '一次性')
    assert.equal(events.length, 1)
    await store.deleteBotTask(task)
    assert.deepEqual(events[1], { entity: task, deleted: true, persisted: false })
    assert.deepEqual(await store.listBotTasks(), [])
    stop()
    await store.createBotExecution(bot, '取消订阅')
    assert.equal(events.length, 2)
  } finally { stop() }
})

test('clearSession 给旧会话写结束标记、保留旧目录，并新建不同 id 的会话', async () => {
  const first = await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [message('old-1', '第一轮', 1)])
  const oldConversationFile = paths.sessionConversationFile(agent, first)

  const second = await store.clearSession(agent, 'manual')
  assert.notEqual(second, first)
  assert.equal(store.activeSessionId(agent), second)
  // 清空后当前会话为空，但旧目录与旧对话原样保留
  assert.deepEqual(await store.loadSessionMessages(agent), [])
  assert.equal(existsSync(paths.sessionDir(agent, first)), true)
  assert.equal(existsSync(oldConversationFile), true)
  const oldStored = await readJsonFile<{ sessionId: string; messages: StoredMessage[] }>(oldConversationFile)
  assert.equal(oldStored.sessionId, first)
  assert.equal(oldStored.messages[0].content, '第一轮')

  const oldMeta = await readJsonFile<{ endedAt?: string; endReason?: string }>(
    paths.sessionMetaFile(agent, first),
  )
  assert.equal(typeof oldMeta.endedAt, 'string')
  assert.equal(oldMeta.endReason, 'manual')
  const newMeta = await readJsonFile<{ endedAt?: string }>(paths.sessionMetaFile(agent, second))
  assert.equal(newMeta.endedAt, undefined)

  assert.deepEqual(await store.listSessionDirs(agent), [first, second].sort())

  // 空闲清空使用 idle 原因
  const third = await store.clearSession(agent, 'idle')
  assert.notEqual(third, second)
  const secondMeta = await readJsonFile<{ endedAt?: string; endReason?: string }>(
    paths.sessionMetaFile(agent, second),
  )
  assert.equal(typeof secondMeta.endedAt, 'string')
  assert.equal(secondMeta.endReason, 'idle')
  assert.equal(store.activeSessionId(agent), third)
})

test('appendSessionMessages 按 id 去重、按 turn 排序，后写覆盖同 id 消息', async () => {
  await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [
    message('b', 'B 旧内容', 2),
    message('a', 'A', 1),
  ])
  // 同 id 再次追加：内容更新但数量不增加
  await store.appendSessionMessages(agent, [message('b', 'B 新内容', 2, 'assistant')])
  const list = await store.loadSessionMessages(agent)
  assert.deepEqual(list.map((item) => item.id), ['a', 'b'])
  assert.equal(list[1].content, 'B 新内容')
  assert.equal(list[1].role, 'assistant')

  // 无 id 的消息也参与按 turn 排序
  await store.appendSessionMessages(agent, [message('', '第三轮', 3)])
  const sorted = await store.loadSessionMessages(agent)
  assert.deepEqual(sorted.map((item) => item.turn), [1, 2, 3])
  assert.equal(sorted.length, 3)
})

test('replaceTurnMessages 只覆盖指定 turn，其余回合与排序保持不变', async () => {
  await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [
    message('a1', 'A1', 1),
    message('a2', 'A2', 1, 'assistant'),
    message('b1', 'B1', 2),
    message('b2', 'B2', 2, 'assistant'),
  ])

  await store.replaceTurnMessages(agent, 2, [
    message('b1', 'B1 覆盖', 2),
    message('b2', 'B2 覆盖', 2, 'assistant'),
  ])
  let list = await store.loadSessionMessages(agent)
  assert.deepEqual(list.map((item) => item.turn), [1, 1, 2, 2])
  assert.deepEqual(list.map((item) => item.id), ['a1', 'a2', 'b1', 'b2'])
  assert.equal(list[2].content, 'B1 覆盖')
  assert.equal(list[3].content, 'B2 覆盖')

  // 用更少的消息覆盖时，该 turn 的多余旧消息要删除
  await store.replaceTurnMessages(agent, 1, [message('a1', '只剩用户消息', 1)])
  list = await store.loadSessionMessages(agent)
  assert.deepEqual(list.map((item) => item.turn), [1, 2, 2])
  assert.equal(list.some((item) => item.id === 'a2'), false)
  assert.equal(list[0].content, '只剩用户消息')
})

test('会话 id 守卫：对话文件属于旧会话时，晚到的追加与覆盖都被丢弃', async () => {
  const first = await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [message('old-1', '旧会话消息', 1)])
  const second = await store.clearSession(agent, 'manual')
  assert.notEqual(second, first)

  // 模拟旧回合写入：当前会话目录里的对话文件仍标记着旧 sessionId
  const currentFile = paths.sessionConversationFile(agent, second)
  await writeFile(currentFile, JSON.stringify({
    version: 1,
    sessionId: first,
    messages: [message('stale', '旧内容', 0)],
  }), 'utf8')

  await store.appendSessionMessages(agent, [message('late', '迟到的追加', 1)])
  await store.replaceTurnMessages(agent, 1, [message('late', '迟到的覆盖', 1)])

  // 守卫按文件里的 sessionId 判定：不是当前会话就整次丢弃，文件保持原样
  const stored = await readJsonFile<{ sessionId: string; messages: StoredMessage[] }>(currentFile)
  assert.equal(stored.sessionId, first)
  assert.deepEqual(stored.messages.map((item) => item.id), ['stale'])
  // loadSessionMessages 同样校验 sessionId，返回空
  assert.deepEqual(await store.loadSessionMessages(agent), [])
})

test('并发追加经实体队列串行执行，不丢消息', async () => {
  await store.ensureSession(agent)
  const total = 20
  await Promise.all(
    Array.from({ length: total }, (_, index) =>
      store.appendSessionMessages(agent, [message(`m${index}`, `第 ${index + 1} 条`, index + 1)]),
    ),
  )
  const list = await store.loadSessionMessages(agent)
  assert.equal(list.length, total)
  assert.deepEqual(list.map((item) => item.turn), Array.from({ length: total }, (_, index) => index + 1))
  assert.equal(new Set(list.map((item) => item.id)).size, total)
})

test('clearAllSessionsForTest 删除会话根并清空内存状态', async () => {
  await store.ensureSession(agent)
  await store.appendSessionMessages(agent, [message('x', '内容', 1)])
  assert.equal((await store.loadSessionMessages(agent)).length, 1)

  await store.clearAllSessionsForTest()
  assert.equal(store.activeSessionId(agent), null)
  assert.deepEqual(await store.loadSessionMessages(agent), [])
  assert.equal(existsSync(paths.sessionEntityDir(agent)), false)
  assert.deepEqual(await store.listSessionDirs(agent), [])
  assert.equal(store.getSessionStatus(agent), 'idle')

  // 清空后可重新建立会话
  const next = await store.ensureSession(agent)
  assert.equal(store.activeSessionId(agent), next)
  assert.equal(existsSync(paths.sessionDir(agent, next)), true)
})

test('没有会话时读取为空，不创建任何目录', async () => {
  assert.deepEqual(await store.loadSessionMessages(agent), [])
  assert.equal(store.activeSessionId(agent), null)
  assert.equal(store.getSessionStatus(agent), 'idle')
  const snapshot = await store.sessionSnapshot(agent)
  assert.equal(snapshot.sessionId, null)
  assert.deepEqual(snapshot.messages, [])
  assert.equal(existsSync(paths.sessionEntityDir(agent)), false)

  // 空会话（刚创建、还没写消息）同样返回 []
  await store.ensureSession(agent)
  assert.deepEqual(await store.loadSessionMessages(agent), [])
})


test('Task 索引只在冷启动读盘，列表返回副本并保留实时状态', async () => {
  const bot: BotDefinition = {
    id: 'probe', name: '测试', source: 'builtin', tag: '测试', description: '索引测试',
    interactionType: 'task', agentVisible: true, tools: [], maxSteps: 1, timeoutMs: 1000,
  }
  const task = await store.createBotExecution(bot, '原始标题')
  const file = join(paths.sessionEntityDir(task), 'task.json')
  const original = await readFile(file, 'utf8')
  // 临时破坏隔离数据：热查询仍应使用索引，而非再次解析磁盘文件。
  await writeFile(file, '{}', 'utf8')
  const first = await store.listBotTasks()
  assert.equal(first.length, 1)
  first[0].title = '外部修改'
  assert.equal((await store.listBotTasks())[0].title, '原始标题')
  store.setSessionStatus(task, 'running')
  assert.equal((await store.listBotTasks())[0].status, 'running')
  await writeFile(file, original, 'utf8')
  store.resetSessionMemoryForTest()
  assert.equal((await store.listBotTasks())[0].title, '原始标题')
  assert.equal((await store.listBotTasks())[0].status, 'idle')
  await store.deleteBotTask(task)
  assert.deepEqual(await store.listBotTasks(), [])
})

test('会话型按 Bot 续聊，重启恢复当前指针，清空后不恢复旧会话', async () => {
  const bot = {
    id: 'quiz', name: '猜人名', tag: '游戏', description: '猜人名', source: 'user',
    interactionType: 'conversation', agentVisible: true, tools: [], maxSteps: 1, timeoutMs: 1000,
  } as const
  const open = () => store.createBotExecution({ ...bot, tools: [] }, '开始')
  const entity = await open()
  assert.equal(entityKey(entity), 'conversation:quiz')
  assert.deepEqual(parseEntityKey(entityKey(entity)), entity)
  const first = await store.ensureSession(entity)
  store.resetSessionMemoryForTest()
  assert.equal(await store.ensureSession(await open()), first)
  const second = await store.clearSession(entity, 'manual')
  assert.notEqual(first, second)
  store.resetSessionMemoryForTest()
  assert.equal(await store.ensureSession(await open()), second)
  assert.deepEqual(await store.listBotTasks(), [])
})
