/** 使用真实文件工具复现缩进差异，并检查歧义保护与文件编码。 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerFilesystemTools } from '../src/main/agent-runtime/tools/fs-tools'
import { ToolRegistry } from '../src/main/agent-runtime/tools/types'
import { executeToolCalls } from '../src/main/agent-runtime/agent/tool-scheduler'

const registry = new ToolRegistry()
registerFilesystemTools(registry)
const context = { sessionId: 'test', requestId: 'test' }

test('跨注册表同路径排队，异路径可并行，取消不落盘', { timeout: 5000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'parallax-edit-'))
  const path = join(dir, '甲.txt')
  const other = new ToolRegistry()
  registerFilesystemTools(other)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const undo = { recordCreate: () => gate, recordEdit() {}, recordDelete() {} }
  const first = registry.execute('write', { path, content: '原文' }, { ...context, undo })
  const controller = new AbortController()
  const cancelled = assert.rejects(other.execute('write', { path, content: '覆盖' },
    { ...context, signal: controller.signal }), { name: 'AbortError' })
  const read = other.execute('read', { path }, context)
  try {
    await other.execute('write', { path: join(dir, '乙.txt'), content: '独立' }, context)
    controller.abort()
    release()
    await Promise.all([first, cancelled])
    assert.equal(String(await read).trim(), '1\t原文')
  } finally {
    release()
    await Promise.allSettled([first, cancelled, read])
    await rm(dir, { recursive: true, force: true })
  }
})

test('同批四处编辑均保留，失败后仍能按顺序读取、删除和重建', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'parallax-edit-'))
  try {
    const path = join(dir, '中文.txt')
    await writeFile(path, '甲乙丙丁')
    const calls = [...'甲乙丙丁缺'].map((oldString, i) => ({
      id: String(i), name: 'edit', arguments: { path, oldString, newString: String(i) }
    }))
    const results = await executeToolCalls(registry, [
      ...calls,
      { id: '5', name: 'read', arguments: { path } },
      { id: '6', name: 'delete', arguments: { path } },
      { id: '7', name: 'write', arguments: { path, content: '重建' } }
    ], { ...context }, new AbortController().signal)
    assert.deepEqual(results.filter(r => r.error).map(r => r.id), ['4'])
    assert.equal(String(results[5].output).trim(), '1\t0123')
    assert.equal(await readFile(path, 'utf8'), '重建')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

for (const [name, source, oldString, newString, expected] of [
  ['单行少两个空格', '    <h2>追溯审计</h2>', '  <h2>追溯审计</h2>', '  <h2>审计记录</h2>', '    <h2>审计记录</h2>'],
  ['单行多两个空格', '  <h2>追溯审计</h2>', '    <h2>追溯审计</h2>', '    <h2>审计记录</h2>', '  <h2>审计记录</h2>'],
  ['Tab 与空格差异', '\t<h2>追溯审计</h2>', '    <h2>追溯审计</h2>', '    <h2>审计记录</h2>', '\t<h2>审计记录</h2>'],
  ['多行整体偏移', '    <section>\n      <h2>追溯审计</h2>\n    </section>', '<section>\n  <h2>追溯审计</h2>\n</section>', '<section>\n  <h2>审计记录</h2>\n</section>', '    <section>\n      <h2>审计记录</h2>\n    </section>'],
  ['CRLF 中文与空行', '    <section>\r\n\r\n      <h2>追溯审计</h2>\r\n    </section>', '<section>\n\n  <h2>追溯审计</h2>\n</section>', '<section>\n\n  <h2>审计记录</h2>\n</section>', '    <section>\r\n\r\n      <h2>审计记录</h2>\r\n    </section>'],
] as const) {
  test(`缩进容错：${name}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'parallax-edit-'))
    try {
      const path = join(dir, '设计稿.html')
      await writeFile(path, source)
      await registry.execute('edit', { path, oldString, newString }, context)
      assert.equal(await readFile(path, 'utf8'), expected)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
}

test('容错匹配多处时拒绝误改，replaceAll 保留各处缩进和美元符号', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'parallax-edit-'))
  try {
    const path = join(dir, '设计稿.html')
    const source = '  <h2>追溯审计</h2>\n    <h2>追溯审计</h2>'
    await writeFile(path, source)
    const args = { path, oldString: '      <h2>追溯审计</h2>', newString: '      <h2>$& $1 审计记录</h2>' }
    await assert.rejects(registry.execute('edit', args, context), /ambiguous/)
    assert.equal(await readFile(path, 'utf8'), source)
    await registry.execute('edit', { ...args, replaceAll: true }, context)
    assert.equal(await readFile(path, 'utf8'), '  <h2>$& $1 审计记录</h2>\n    <h2>$& $1 审计记录</h2>')
    await assert.rejects(registry.execute('edit', { path, oldString: '', newString: 'x' }, context), /empty|为空/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
