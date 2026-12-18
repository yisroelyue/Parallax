/** 验证对话卡独立拖动、输入锚点与仅本次运行的位置记忆。 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

function evaluate(path, load, globals = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', ...Object.keys(globals), code)(load, module, module.exports, ...Object.values(globals))
  return module.exports
}

function fixture() {
  const constants = evaluate('src/shared/summon.ts', () => ({}))
  const geometry = evaluate('src/main/windows/summon-layout.ts', () => constants)
  const { IPC } = evaluate('src/shared/channels.ts', () => ({}))
  const area = { x: 0, y: 0, width: 1920, height: 1040 }
  const display = { workArea: area, bounds: { ...area, height: 1080 } }
  const intervals = []
  let metrics
  class Window extends EventEmitter {
    visible = false
    focused = false
    boundsWrites = 0
    constructor(options) {
      super()
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, value) => { if (channel === IPC.summonMetrics) metrics = value },
        isDevToolsOpened: () => false,
      })
    }
    isDestroyed() { return false }
    isVisible() { return this.visible }
    isFocused() { return this.focused }
    setAlwaysOnTop() {}
    setOpacity() {}
    setShape(shape) { this.shape = shape }
    setBounds(bounds) { this.bounds = bounds; this.boundsWrites++ }
    getBounds() { return this.bounds }
    loadFile() { return Promise.resolve() }
    showInactive() { this.visible = true }
    show() { this.visible = true }
    focus() { this.focused = true }
    hide() { this.visible = false; this.focused = false }
  }
  const manager = evaluate('src/main/windows/manager.ts', name => {
    if (name === 'electron') return {
      app: { getAppPath: () => '.' }, BrowserWindow: Window, powerMonitor: new EventEmitter(),
      screen: { getPrimaryDisplay: () => display, getDisplayMatching: () => display,
        getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 500, y: 500 }) },
    }
    if (name === 'node:path') return require(name)
    if (name.endsWith('/summon-layout')) return geometry
    if (name.endsWith('/summon')) return constants
    if (name.endsWith('/channels')) return { IPC }
    if (name.endsWith('/registry')) return { APP_REGISTRY: [] }
    if (name.endsWith('/types')) return { ipcNamespaceArguments: () => [] }
    if (name.endsWith('/taskbar')) return {
      bindTaskbarOwner() {}, taskbarBounds: () => ({ x: 0, y: 1040, width: 1920, height: 40 }),
    }
    return {}
  }, {
    __dirname: '.', process: { env: {}, platform: 'linux' },
    setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
    setInterval: callback => { intervals.push(callback); return intervals.length },
  })
  const window = manager.createSummonWindow()
  window.emit('ready-to-show')
  manager.resizeSummon(54, 38)
  manager.setSummonExpanded(true)
  const initial = { layout: metrics.conversationLayout }
  function world(rect) {
    const bounds = window.getBounds()
    return { ...rect, x: rect.x + bounds.x, y: rect.y + bounds.y }
  }
  function drag(dx, dy) {
    manager.dragSummonConversation('start', 500, 100)
    manager.dragSummonConversation('move', 500 + dx, 100 + dy)
    manager.dragSummonConversation('end', 500 + dx, 100 + dy)
  }
  return { manager, window, intervals, drag, initial, world, metrics: () => metrics }
}

test('拖动只改变对话卡位置，定时校准不覆盖位置，输入卡继续锚定任务栏', () => {
  const f = fixture()
  const originalComposer = f.world(f.initial.layout.composer)
  const originalConversation = f.world(f.initial.layout.conversation)
  f.drag(180, 80)
  const layout = f.metrics().conversationLayout
  assert.deepEqual(f.world(layout.composer), originalComposer)
  assert.deepEqual(f.world(layout.conversation), { ...originalConversation, x: originalConversation.x + 180, y: originalConversation.y + 80 })
  const bounds = { ...f.window.getBounds() }
  f.intervals.forEach(callback => callback())
  assert.deepEqual(f.window.getBounds(), bounds)
  assert.equal(f.window.shape.length, 2)
})

test('连续拖动不移动或缩放透明窗口，输入卡局部坐标与命中区域始终不变', () => {
  const f = fixture()
  const bounds = { ...f.window.getBounds() }
  const writes = f.window.boundsWrites
  const composer = { ...f.initial.layout.composer }
  f.manager.dragSummonConversation('start', 500, 100)
  for (const [x, y] of [[510, 120], [720, 220], [210, 160], [10000, 10000], [-10000, -10000]]) {
    f.manager.dragSummonConversation('move', x, y)
    assert.deepEqual(f.window.getBounds(), bounds)
    assert.equal(f.window.boundsWrites, writes)
    assert.deepEqual(f.metrics().conversationLayout.composer, composer)
    assert.deepEqual(f.window.shape[0], {
      x: composer.x - 16, y: composer.y - 8,
      width: composer.width + 32, height: composer.height + 16,
    })
  }
  f.manager.dragSummonConversation('end', 0, 0)
})

test('隐藏唤起、收起展开和帮助页往返均保留位置，新运行恢复默认位置', () => {
  const f = fixture()
  f.drag(-140, 60)
  const position = f.world(f.metrics().conversationLayout.conversation)
  f.manager.hideSummon()
  f.manager.showSummon()
  assert.deepEqual(f.world(f.metrics().conversationLayout.conversation), position)
  f.manager.setSummonExpanded(false)
  assert.equal(f.metrics().conversationLayout, null)
  assert.equal(f.window.shape.length, 1)
  f.manager.setSummonExpanded(true)
  assert.deepEqual(f.world(f.metrics().conversationLayout.conversation), position)
  f.manager.setSummonExpanded(true, true)
  assert.equal(f.metrics().conversationLayout, null)
  f.manager.setSummonExpanded(true, false)
  assert.deepEqual(f.world(f.metrics().conversationLayout.conversation), position)
  const restarted = fixture()
  assert.deepEqual(restarted.world(restarted.metrics().conversationLayout.conversation),
    restarted.world(restarted.initial.layout.conversation))
  assert.notDeepEqual(restarted.world(restarted.metrics().conversationLayout.conversation), position)
})

test('多行输入向上增长仍保持输入卡底边，拖出屏幕时标题区域可取回', () => {
  const f = fixture()
  f.drag(100, 60)
  const oldComposer = f.world(f.metrics().conversationLayout.composer)
  f.manager.resizeSummon(200, 110)
  const composer = f.world(f.metrics().conversationLayout.composer)
  assert.equal(composer.y + composer.height, oldComposer.y + oldComposer.height)
  f.drag(10000, 10000)
  const conversation = f.world(f.metrics().conversationLayout.conversation)
  assert.ok(conversation.x <= 1920 - 80)
  assert.ok(conversation.y <= 1040 - 40)
})
