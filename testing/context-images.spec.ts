/** 本地模型接口替身验证真实压缩、预览和图片工具；不访问外部模型。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('压缩后多次预览不恢复旧原文，图片读取返回视觉载荷', async () => {
  const home = await mkdtemp(join(tmpdir(), 'parallax-context-'))
  process.env.PARALLAX_TEST_HOME = home
  const { AgentRuntime } = await import('../src/main/agent-runtime/agent/runtime')
  const { ToolRegistry, isImageToolOutput } = await import('../src/main/agent-runtime/tools/types')
  const { registerFilesystemTools } = await import('../src/main/agent-runtime/tools/fs-tools')
  const store = await import('../src/main/storage/session-store')
  const registry = new ToolRegistry()
  registerFilesystemTools(registry)
  const runtime = new AgentRuntime(registry)
  const server = createServer(async (req, res) => {
    for await (const chunk of req) { void chunk }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: '保留的压缩摘要' } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const config = { url: `http://127.0.0.1:${address.port}`, apiKey: 'test', model: 'test' }
    const entity = { kind: 'agent' as const }
    await store.ensureSession(entity)
    await store.appendSessionMessages(entity, [{ id: 'u1', role: 'user', content: '压缩前的完整原文', turn: 1 }])
    assert.ok((await runtime.previewMessages('agent', config)).some(message => message.content === '压缩前的完整原文'))
    await runtime.compact('agent', config)
    for (let i = 0; i < 3; i++) {
      const preview = await runtime.previewMessages('agent', config)
      assert.ok(preview.some(message => String(message.content).includes('保留的压缩摘要')))
      assert.ok(!preview.some(message => message.content === '压缩前的完整原文'))
    }
    const path = join(home, '桌面截图.png')
    const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=', 'base64')
    await writeFile(path, data)
    const image = await registry.execute('read', { path }, { sessionId: 'test', requestId: 'test' })
    assert.ok(isImageToolOutput(image))
    assert.equal(image.image.mediaType, 'image/png')
    assert.deepEqual(Buffer.from(image.image.data, 'base64'), data)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await store.clearAllSessionsForTest()
    const { closeMemoryStore } = await import('../src/main/agent-runtime/services/memory/memory-store')
    await closeMemoryStore()
    await rm(home, { recursive: true, force: true })
  }
})
