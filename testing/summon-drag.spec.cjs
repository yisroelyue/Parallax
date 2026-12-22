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

function fixture(platform = 'linux') {
  const constants = evaluate('src/shared/summon.ts', () => ({}))
  const { IPC } = evaluate('src/shared/channels.ts', () => ({}))
  const area = { x: 0, y: 0, width: 1920, height: 1040 }
  const display = { workArea: area, bounds: { ...area, height: 1080 } }
  const secondaryArea = { x: -1560, y: 40, width: 1560, height: 1040 }
  const secondaryDisplay = { workArea: secondaryArea, bounds: { ...secondaryArea, width: 1600, x: -1600 } }
  const intervals = []
  const timeouts = new Map()
  let nextTimeout = 0
  class Window extends EventEmitter {
    destroyed = false
    visible = false
    focused = false
    sent = []
    boundsWrites = 0
    opacity = 1
    showOpacities = []
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, value) => { this.sent.push([channel, value]) },
        isDevToolsOpened: () => false,
      })
    }
    isDestroyed() { return this.destroyed }
    destroy() {
      this.destroyed = true
      this.visible = false
      this.emit('closed')
    }
    removeMenu() {}
    isVisible() { return this.visible }
    isFocused() { return this.focused }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setOpacity(value) { this.opacity = value }
    blur() { this.focused = false }
    setBounds(bounds) { this.bounds = bounds; this.boundsWrites++ }
    getBounds() { return this.bounds }
    loadFile() { return Promise.resolve() }
    showInactive() { this.visible = true }
    show() { this.showOpacities.push(this.opacity); this.visible = true; this.focused = true }
    focus() { this.focused = true }
    hide() { this.visible = false; this.focused = false }
  }
  const manager = evaluate('src/main/windows/manager.ts', name => {
    if (name === 'electron') return {
      app: { getAppPath: () => '.' }, BrowserWindow: Window, powerMonitor: new EventEmitter(),
      screen: { getPrimaryDisplay: () => display,
        getDisplayMatching: bounds => bounds.x + bounds.width / 2 < 0 ? secondaryDisplay : display,
        getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 500, y: 500 }) },
    }
    if (name === 'node:path') return require(name)
    if (name.endsWith('/summon')) return constants
    if (name.endsWith('/channels')) return { IPC }
    if (name.endsWith('/registry')) return { APP_REGISTRY: [] }
    if (name.endsWith('/types')) return { ipcNamespaceArguments: () => [] }
    if (name.endsWith('/taskbar')) return {
      bindTaskbarOwner() {}, taskbarBounds: () => ({ x: 0, y: 1040, width: 1920, height: 40 }),
    }
    return {}
  }, {
    __dirname: '.', process: { env: {}, platform },
    setTimeout: callback => { timeouts.set(++nextTimeout, callback); return nextTimeout },
    clearTimeout: id => timeouts.delete(id), clearInterval() {},
    setInterval: callback => { intervals.push(callback); return intervals.length },
  })
  const window = manager.createSummonWindow()
  window.emit('ready-to-show')
  return { manager, window, intervals, timeouts, IPC, secondaryArea, constants }
}

test('Windows 对话窗每次透明显示，快速收起后只恢复当前唤起的透明度', () => {
  const { manager, timeouts } = fixture('win32')
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  assert.deepEqual(card.showOpacities, [0])
  assert.equal(timeouts.size, 1)
  manager.toggleSummon()
  assert.equal(timeouts.size, 0)

  manager.toggleSummon()
  assert.equal(card.opacity, 0)
  assert.equal(timeouts.size, 1)
  const [id, reveal] = timeouts.entries().next().value
  timeouts.delete(id)
  reveal()
  assert.equal(card.opacity, 1)

  manager.toggleSummon()
  manager.toggleSummon()
  assert.deepEqual(card.showOpacities, [0, 0, 0])
})

test('热键创建独立对话窗，拖动、收起、重开均不改变任务栏输入卡', () => {
  const { manager, window, intervals, IPC } = fixture()
  const original = window.getBounds()
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  assert.notEqual(card, window)
  card.emit('ready-to-show')
  assert.ok(card.isVisible() && card.isFocused())
  assert.ok(card.getBounds().width > 1920 * 0.35)
  assert.ok(card.getBounds().height <= 1040)
  const moved = { ...card.getBounds(), x: 110 }
  card.setBounds(moved)
  intervals.forEach(tick => tick())
  manager.toggleSummon()
  assert.equal(card.isVisible(), false)
  assert.equal(window.isVisible(), true)
  manager.toggleSummon()
  assert.equal(manager.getWindow('conversation'), card)
  assert.deepEqual(card.getBounds(), moved)
  assert.deepEqual(window.getBounds(), original)
  assert.equal(window.boundsWrites, 0)
  assert.deepEqual(window.sent.filter(([channel]) => channel === IPC.conversationVisible).map(([, value]) => value), [true, false, true])
})

test('首次加载期间再次按热键取消显示，关闭事件只隐藏对话窗', () => {
  const { manager, window } = fixture()
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  manager.toggleSummon()
  card.emit('ready-to-show')
  assert.equal(card.isVisible(), false)
  manager.toggleSummon()
  let prevented = false
  card.emit('close', { preventDefault() { prevented = true } })
  assert.ok(prevented && !card.isVisible() && window.isVisible())
})

test('选区分析在副屏对话旁打开，替换和关闭均不影响对话窗', async () => {
  const { manager, secondaryArea } = fixture()
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  card.setBounds({ x: -1100, y: 80, width: 450, height: 800 })

  await manager.openSelectionAnalysis(card, 'first', 'agent', '第一段')
  const first = manager.getWindow('selectionAnalysis')
  const bounds = first.getBounds()
  assert.deepEqual(bounds, { x: -638, y: 160, width: 540, height: 640 })
  assert.ok(bounds.x + bounds.width <= secondaryArea.x + secondaryArea.width)
  assert.equal(first.options.parent, undefined)
  assert.equal(first.options.modal, undefined)
  assert.equal(first.options.frame, false)
  assert.equal(first.isVisible(), true)
  assert.equal(card.isVisible(), true)
  assert.deepEqual(manager.getSelectionAnalysis(first), { entityKey: 'agent', text: '第一段' })
  assert.equal(manager.getSelectionAnalysis(card), null)

  const opening = manager.openSelectionAnalysis(card, 'second', 'agent', '第二段')
  const second = manager.getWindow('selectionAnalysis')
  assert.equal(first.isDestroyed(), true)
  manager.closeSelectionAnalysis(card, 'first')
  assert.equal(second.isDestroyed(), false)
  manager.closeSelectionAnalysis(card, 'second')
  await opening
  assert.equal(second.isVisible(), false)
  assert.equal(manager.getWindow('selectionAnalysis'), null)
  assert.equal(card.isVisible(), true)
})

test('对话靠右时分析窗口紧邻左侧，显示前校正初始坐标', async () => {
  const { manager } = fixture('win32')
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  card.setBounds({ x: 1200, y: 0, width: 670, height: 1000 })

  const opening = manager.openSelectionAnalysis(card, 'selection', 'agent', '选区')
  const popup = manager.getWindow('selectionAnalysis')
  popup.setBounds({ ...popup.getBounds(), x: 0, y: 0 })
  await opening

  assert.deepEqual(popup.getBounds(), { x: 648, y: 180, width: 540, height: 640 })
  assert.equal(popup.isVisible(), true)
})

test('对话窗打开时多行输入只向上增高，任务栏底边不变', () => {
  const { manager, window, constants } = fixture()
  const before = window.getBounds()
  manager.toggleSummon()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const original = card.getBounds()
  manager.resizeSummon(144)
  const after = window.getBounds()
  assert.equal(after.height, 144 + constants.SUMMON_MENU_RESERVE)
  assert.equal(after.y + after.height, before.y + before.height)
  assert.deepEqual(card.getBounds(), original)
})

test('任务栏输入区与工具栏共用四分之一屏宽，帮助页收起后恢复居中', () => {
  const { manager, window, constants } = fixture()
  const before = window.getBounds()
  const metrics = manager.getSummonMetrics()
  assert.equal(metrics.composerCardWidth, 480)
  assert.equal(before.width, metrics.composerCardWidth + constants.SUMMON_PADDING_X * 2)
  assert.equal(before.x + before.width / 2, 960)

  manager.setSummonHelp(true)
  const help = window.getBounds()
  assert.equal(help.width, metrics.conversationCardWidth + constants.SUMMON_PADDING_X * 2)
  assert.equal(help.x + help.width / 2, 960)
  assert.equal(help.y + help.height, before.y + before.height)
  manager.setSummonHelp(false)
  assert.deepEqual(window.getBounds(), before)
})

test('快速移动按对话卡所在的副屏工作区对齐，收起重开后保留位置', () => {
  const { manager, window, secondaryArea } = fixture()
  const dockBounds = window.getBounds()
  manager.showConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const moved = { ...card.getBounds(), x: -1200, y: 58 }
  card.setBounds(moved)
  const available = secondaryArea.width - moved.width
  for (const [position, offset] of [['left', 0], ['center', Math.round(available / 2)], ['right', available]]) {
    manager.moveConversation(position)
    assert.deepEqual(card.getBounds(), { ...moved, x: secondaryArea.x + offset })
  }
  const positioned = card.getBounds()
  manager.hideConversation()
  manager.moveConversation('left')
  manager.showConversation()
  assert.deepEqual(card.getBounds(), positioned)
  assert.deepEqual(window.getBounds(), dockBounds)
})
