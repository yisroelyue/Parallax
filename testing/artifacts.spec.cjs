// 隔离 Electron 窗口依赖，验证真实文件交付与事件边界。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')

test('成品交付支持二进制、覆盖与撤销，失败及直接写盘不通知', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallax-artifacts-'))
  const artifactsDir = path.join(root, 'artifacts')
  const api = {}
  const js = ts.transpileModule(fs.readFileSync('src/main/services/artifacts.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports', 'require', js)(api, id => {
    if (id === 'electron') return { app: { once() {} }, shell: {} }
    if (id.includes('storage/paths')) return { PARALLAX_PATHS: { artifactsDir } }
    if (id.includes('windows/manager')) return { broadcast() {} }
    if (id.includes('shared/channels')) return { IPC: {} }
    return require(id)
  })
  try {
    const events = []
    api.onArtifactDelivered((item, change) => events.push(change))
    const source = path.join(root, '源文件.bin')
    fs.writeFileSync(source, Buffer.from([0, 255, 128]))
    const undo = []
    const ctx = { undo: { recordCreate: p => undo.push(['create', p]), recordEdit: p => undo.push(['edit', p]) } }
    const item = await api.deliverArtifact(source, '成品.bin', ctx)
    assert.deepEqual(fs.readFileSync(item.path), fs.readFileSync(source))
    assert.equal(fs.existsSync(source), true)
    fs.writeFileSync(source, '更新内容')
    await api.deliverArtifact(source, '成品.bin', ctx)
    assert.equal(fs.readFileSync(item.path, 'utf8'), '更新内容')
    assert.deepEqual(events, ['created', 'updated'])
    assert.deepEqual(undo.map(x => x[0]), ['create', 'edit'])
    await api.addArtifact({ name: '直接写入.md', content: '内容' })
    await assert.rejects(api.deliverArtifact(source, '../越界.bin'))
    await assert.rejects(api.deliverArtifact(root, '目录.bin'))
    await assert.rejects(api.deliverArtifact(item.path, '成品.bin'))
    await assert.rejects(api.deliverArtifact(source, '成品.bin', { signal: AbortSignal.abort() }))
    await assert.rejects(api.deliverArtifact(path.join(root, '不存在'), '失败.bin'))
    assert.deepEqual(events, ['created', 'updated'])
    assert.equal(fs.readFileSync(item.path, 'utf8'), '更新内容')
    assert.equal(fs.readdirSync(artifactsDir).some(x => x.startsWith('.delivery-')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
