/** 直接运行会话 store，验证执行期间的正文分段，不依赖最终快照修正。 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildSync } = require('esbuild')

const code = buildSync({
  stdin: { contents: "export { chat } from './src/renderer/src/windows/menu/chat'; export { agentClient } from './src/renderer/src/services/agent-client'", resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['vue'], tsconfig: 'tsconfig.web.json',
}).outputFiles[0].text

async function streamedSnapshots(events) {
  const module = { exports: {} }
  const api = { session: {
    current: async () => ({ sessionId: null, messages: [], status: 'idle' }),
    logs: async () => [],
  } }
  new Function('require', 'module', 'exports', 'window', code)(require, module, module.exports, { parallax: api })
  const { chat, agentClient } = module.exports
  const snapshots = []
  agentClient.chatStream = async function* () {
    for (const event of events) {
      yield event
      snapshots.push(chat.state.draft?.text ?? '')
    }
  }
  await chat.send('开始执行')
  return snapshots
}

test('新一轮正文在执行中立即分段，同轮增量保持连续', async () => {
  const snapshots = await streamedSnapshots([
    { type: 'round', round: 1 },
    { type: 'token', text: '先读取' },
    { type: 'token', text: '文件。' },
    { type: 'round', round: 2 },
    { type: 'token', text: '接着修改。' },
    { type: 'token', text: '已完成。' },
  ])
  assert.deepEqual(snapshots, ['', '先读取', '先读取文件。', '先读取文件。', '先读取文件。\n\n接着修改。', '先读取文件。\n\n接着修改。已完成。'])
})

test('没有轮次事件的 Bot 在工具调用后的正文单独成段', async () => {
  const snapshots = await streamedSnapshots([
    { type: 'token', text: '查看资料。' },
    { type: 'tool', id: 'read-1', name: 'read', running: true, error: false },
    { type: 'tool', id: 'read-1', name: 'read', running: false, error: false },
    { type: 'token', text: '资料已找到。' },
  ])
  assert.equal(snapshots.at(-1), '查看资料。\n\n资料已找到。')
})

test('连续纯工具轮次和空增量不会重复插入空段', async () => {
  const snapshots = await streamedSnapshots([
    { type: 'round', round: 1 },
    { type: 'token', text: '准备处理。' },
    { type: 'round', round: 2 },
    { type: 'token', text: '' },
    { type: 'round', round: 3 },
    { type: 'round', round: 4 },
    { type: 'token', text: '处理完成。' },
  ])
  assert.equal(snapshots[5], '准备处理。')
  assert.equal(snapshots.at(-1), '准备处理。\n\n处理完成。')
})

test('连续取消后刷新快照，提示仍位于对应用户轮次', async () => {
  const module = { exports: {} }
  const stored = []
  const api = { session: {
    current: async () => ({ sessionId: 'test', messages: [...stored], status: 'idle' }),
    logs: async () => [],
  } }
  new Function('require', 'module', 'exports', 'window', code)(require, module, module.exports, { parallax: api })
  const { chat, agentClient } = module.exports
  agentClient.chatStream = async function* (entity, text, options) {
    stored.push({ id: options.clientMessageId, role: 'user', content: text, turn: stored.length + 1 })
    yield { type: 'cancelled' }
  }
  await chat.send('第一轮')
  await chat.send('第二轮')
  await chat.send('第三轮')
  assert.deepEqual(chat.state.messages.map(message => message.text), ['第一轮', '用户已取消', '第二轮', '用户已取消', '第三轮', '用户已取消'])
})
