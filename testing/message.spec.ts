/** 消息通信方向、旧格式兼容与内部通知落盘的确定性检查。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decodeStoredMessage, encodeStoredMessage, type StoredMessage } from '../src/shared/chat'
import { storedMessagesToSessionMessages } from '../src/main/agent-runtime/agent/transcript'

test('委托消息经过界面编解码仍保留通信方向，模型角色保持 user', () => {
  const stored: StoredMessage = {
    id: 'message-1', role: 'user', content: '检查页面',
    from: 'agent', to: 'bot:probe', origin: 'agent', delegationId: 'delegation-1',
  }
  assert.deepEqual(encodeStoredMessage(decodeStoredMessage(stored)), stored)
  assert.deepEqual(storedMessagesToSessionMessages([stored]), [{ role: 'user', content: '检查页面' }])
})

test('没有通信方向的旧消息仍可读取，不猜测参与者', () => {
  const stored: StoredMessage = { role: 'user', content: '旧消息' }
  const decoded = decodeStoredMessage(stored)
  assert.equal(decoded.from, undefined)
  assert.equal(decoded.to, undefined)
  assert.deepEqual(encodeStoredMessage(decoded), stored)
})

test('Bot 完成通知与系统通知在 Agent 会话中保存真实来源', async () => {
  const home = await mkdtemp(join(tmpdir(), 'parallax-message-test-'))
  const previousHome = process.env.PARALLAX_TEST_HOME
  process.env.PARALLAX_TEST_HOME = home
  const store = await import('../src/main/storage/session-store')
  try {
    const { AgentRuntime } = await import('../src/main/agent-runtime/agent/runtime')
    const { ToolRegistry } = await import('../src/main/agent-runtime/tools/types')
    const runtime = new AgentRuntime(new ToolRegistry())
    await runtime.appendInternalEvent('检查完成', undefined, { from: 'bot:probe', delegationId: 'delegation-1' })
    await runtime.appendInternalEvent('应用通知')
    const messages = await store.loadSessionMessages({ kind: 'agent' })
    assert.deepEqual(messages.map(item => [item.from, item.to, item.role, item.delegationId]), [
      ['bot:probe', 'agent', 'user', 'delegation-1'],
      ['system', 'agent', 'user', undefined],
    ])
    assert.ok(messages.every(item => item.internalEvent))
  } finally {
    await store.clearAllSessionsForTest()
    await rm(home, { recursive: true, force: true })
    if (previousHome === undefined) delete process.env.PARALLAX_TEST_HOME
    else process.env.PARALLAX_TEST_HOME = previousHome
  }
})
