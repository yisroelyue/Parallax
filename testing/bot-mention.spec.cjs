/** 直接运行渲染层 store，验证单独引用不导航、带正文调用对应 Bot。 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export { chat } from './src/renderer/src/windows/menu/chat'; export { agentClient } from './src/renderer/src/services/agent-client'; export { nameGameBotModule } from './src/main/agent-runtime/bots/name-game'", resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['vue'], tsconfig: 'tsconfig.web.json',
}).outputFiles[0].text

function fixture() {
  const prepared = [], sent = [], persisted = []
  const api = {
    session: {
      current: async key => ({ sessionId: null, messages: [], status: 'idle' }),
      logs: async () => [],
    },
    attachments: { persist: async (key, items) => { persisted.push({ key, items }); return items.map(item => ({ id: item.id, localPath: 'attachments/test.txt' })) } },
    bots: { prepare: async (id, prompt) => {
      prepared.push({ id, prompt })
      return id === 'news' || id === 'name-game' ? { kind: 'bot', id, conversation: true }
        : id === 'lingo' ? { kind: 'bot', id, executionId: 'once' }
          : { kind: 'bot', id, taskId: 'new-task' }
    } },
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'window', code)(require, module, module.exports, { parallax: api })
  const { chat, agentClient, nameGameBotModule } = module.exports
  chat.state.bots = [
    nameGameBotModule.definition,
    { id: 'programmer', name: 'Programmer', tag: '编程', interactionType: 'task' },
    { id: 'news', name: '资讯', tag: '资讯推送', interactionType: 'conversation' },
    { id: 'lingo', name: 'Lingo', tag: '翻译', interactionType: 'stateless' },
  ].map(bot => ({ ...bot, source: 'builtin', agentVisible: true, description: '', tools: [], avatar: '' }))
  agentClient.chatStream = async function* (key, prompt, options) {
    sent.push({ key, prompt, options, active: chat.state.activeEntityKey })
    yield { type: 'token', text: '收到' }
  }
  return { chat, prepared, sent, persisted }
}

test('单独 @ 名称、ID 或标签不切换会话、不准备任务、不写消息、不调用模型', async () => {
  for (const text of [
    '@你问我猜', '@name-game  ', '@猜人名', '@Programmer', '@资讯', '@Lingo',
  ]) {
    const { chat, prepared, sent } = fixture()
    await chat.send(text)
    assert.equal(chat.state.activeEntityKey, 'agent')
    assert.equal(prepared.length, 0)
    assert.equal(sent.length, 0)
    assert.equal(chat.displayMessages.length, 0)
    await chat.send(text)
    assert.equal(chat.state.activeEntityKey, 'agent')
    assert.equal(sent.length, 0)
  }
})

test('@ 加正文先切入新 Task，再发送剥除引用后的正文，后续消息续原上下文', async () => {
  const { chat, prepared, sent } = fixture()
  await chat.send('@Programmer\n实现一个功能。')
  assert.deepEqual(prepared, [{ id: 'programmer', prompt: '实现一个功能。' }])
  assert.equal(sent[0].key, 'task:programmer:new-task')
  assert.equal(sent[0].active, sent[0].key)
  assert.equal(sent[0].prompt, '实现一个功能。')
  await chat.send('是中国人。')
  assert.equal(prepared.length, 1)
  assert.equal(sent[1].key, sent[0].key)
})

test('在已有 Bot 对话中单独引用其他 Bot 仍停留原会话', async () => {
  const { chat, prepared, sent } = fixture()
  await chat.send('@Programmer 开始任务')
  const originalKey = chat.state.activeEntityKey
  await chat.send('@资讯')
  assert.equal(chat.state.activeEntityKey, originalKey)
  assert.equal(prepared.length, 1)
  assert.equal(sent.length, 1)
})

test('会话型带正文直达 Bot；一次性带正文保留既有执行方式', async () => {
  for (const [text, key] of [['@你问我猜 我出题，你来猜。', 'conversation:name-game'], ['@资讯 查新闻', 'conversation:news'], ['@Lingo hello', 'run:lingo:once']]) {
    const { chat, sent } = fixture()
    await chat.send(text)
    assert.equal(sent[0].key, key)
    assert.equal(sent[0].prompt.includes('@'), false)
  }
})

test('名称前缀不能误匹配；执行期间单独 @ 不进入普通消息队列', async () => {
  const { chat, prepared, sent } = fixture()
  await chat.send('@你问我猜别的内容')
  assert.equal(prepared.length, 0)
  assert.equal(sent[0].key, 'agent')
  chat.state.status = 'running'
  await chat.send('@你问我猜')
  assert.equal(chat.state.activeEntityKey, 'agent')
  assert.equal(chat.state.queuedTexts.length, 0)
  assert.equal(sent.length, 1)
})

test('@ 名称加附件仍发送附件，并补齐默认说明', async () => {
  const { chat, sent, persisted } = fixture()
  await chat.send('@你问我猜', [{ meta: { id: 'attachment', fileName: 'test.txt', mimeType: 'text/plain' }, payload: { data: 'aGVsbG8=' } }])
  assert.equal(sent[0].key, 'conversation:name-game')
  assert.equal(sent[0].prompt, '请分析这些附件的内容')
  assert.equal(persisted[0].key, sent[0].key)
  assert.equal(sent[0].options.attachments.length, 1)
})
