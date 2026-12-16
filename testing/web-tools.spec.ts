/** 联网工具确定性检查：隔离设置目录，用接口替身验证请求及异常，不消耗真实额度。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('联网工具读取独立密钥、保留来源、限制正文，正确处理错误和取消', async () => {
  const home = await mkdtemp(join(tmpdir(), 'parallax-web-'))
  const previousHome = process.env.PARALLAX_TEST_HOME
  process.env.PARALLAX_TEST_HOME = home
  const originalFetch = globalThis.fetch
  const { defaultSettings, normalizeSettings, saveSettings, loadSettings } = await import('../src/main/services/settings')
  const { registerWebTools } = await import('../src/main/agent-runtime/tools/web-tools')
  const { ToolRegistry } = await import('../src/main/agent-runtime/tools/types')
  const registry = new ToolRegistry()
  registerWebTools(registry)
  const context = { sessionId: 'test', requestId: 'test' }
  const requests: Array<{ url: string; body: Record<string, unknown>; key: string | null }> = []
  let payload: unknown = { results: [] }
  let status = 200
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)), key: new Headers(init?.headers).get('Authorization') })
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    assert.equal(normalizeSettings({}).webSearchApiKey, '')
    assert.equal(normalizeSettings({ webSearchApiKey: 123 }).webSearchApiKey, '')
    assert.ok(registry.definitions().some(tool => tool.name === 'web_search'))
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), /设置 → 工具 → 联网搜索/)
    assert.equal(requests.length, 0)
    const settings = { ...defaultSettings(), webSearchApiKey: '  search-only-secret  ' }
    settings.profiles[0].apiKey = 'chat-only-secret'
    await saveSettings(settings)
    assert.equal((await loadSettings()).webSearchApiKey, 'search-only-secret')
    payload = { results: [{ title: '中文网页', url: 'https://example.com/news', summary: '摘要', snippet: '片段', date: '2026-12-15' }] }
    const output = String(await registry.execute('web_search', { query: ' 中文新闻 ', count: 2 }, context))
    assert.deepEqual(requests.at(-1), {
      url: 'https://api.deepseek.com/v1/tools/search', body: { query: '中文新闻', count: 2, need_content: false }, key: 'Bearer search-only-secret',
    })
    assert.equal(JSON.parse(output).results[0].publishedAt, '2026-12-15')
    assert.ok(!output.includes('secret'))
    payload = { results: [] }
    assert.deepEqual(JSON.parse(String(await registry.execute('web_search', { query: '无匹配' }, context))).results, [])
    for (const args of [{ query: '' }, { query: '字'.repeat(129) }, { query: '词', count: 11 }, { query: '词', count: 1.5 }]) {
      await assert.rejects(registry.execute('web_search', args, context))
    }
    payload = { title: '正文', content: '文'.repeat(30001) }
    const page = JSON.parse(String(await registry.execute('web_fetch', { url: 'https://example.com/article' }, context)))
    assert.equal(page.content.length, 30000)
    assert.equal(page.truncated, true)
    assert.equal(page.url, 'https://example.com/article')
    assert.equal(requests.at(-1)?.url, 'https://api.deepseek.com/v1/tools/fetch')
    assert.deepEqual(requests.at(-1)?.body, { url: page.url })
    for (const url of ['file:///test', 'https://user:password@example.com', 'javascript:alert(1)', '不是网址']) {
      await assert.rejects(registry.execute('web_fetch', { url }, context))
    }
    for (const [code, message] of [[401, '密钥无效'], [402, '余额不足'], [429, '过于频繁']] as const) {
      status = code
      payload = { error: { message: 'search-only-secret' } }
      await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), error => {
        assert.ok(error instanceof Error && error.message.includes(message) && !error.message.includes('secret'))
        return true
      })
    }
    status = 200
    payload = { error: { message: 'secret' } }
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), /异常响应/)
    payload = { results: 'wrong' }
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), /结果列表/)
    payload = { content: '' }
    await assert.rejects(registry.execute('web_fetch', { url: 'https://example.com' }, context), /未能提取/)
    payload = { content: '文'.repeat(800000) }
    await assert.rejects(registry.execute('web_fetch', { url: 'https://example.com' }, context), /响应过大/)
    const cancelled = new AbortController()
    cancelled.abort()
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, { ...context, signal: cancelled.signal }))
    const controller = new AbortController()
    globalThis.fetch = async (_input, init) => {
      const signal = init?.signal
      assert.ok(signal)
      controller.abort()
      signal.throwIfAborted()
      throw new Error('不应到达')
    }
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, { ...context, signal: controller.signal }), { name: 'AbortError' })
    globalThis.fetch = async () => { throw new TypeError('网络错误可能含认证信息') }
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), /无法连接联网搜索服务/)
    await saveSettings({ ...await loadSettings(), webSearchApiKey: '' })
    await assert.rejects(registry.execute('web_search', { query: '新闻' }, context), /尚未配置/)
  } finally {
    globalThis.fetch = originalFetch
    if (previousHome === undefined) delete process.env.PARALLAX_TEST_HOME
    else process.env.PARALLAX_TEST_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})
