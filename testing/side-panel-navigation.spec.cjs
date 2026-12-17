/** 运行真实组件脚本与热键注册逻辑，使用窗口和 DOM 替身隔离桌面环境。 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('@vue/compiler-sfc')
const { EventEmitter } = require('node:events')

function evaluate(source, load, globals = {}) {
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', ...Object.keys(globals), code)(load, module, module.exports, ...Object.values(globals))
  return module.exports
}

function fixture() {
  const { descriptor } = parse(readFileSync('src/renderer/src/windows/side-panel/SidePanelApp.vue', 'utf8'))
  let modal = false
  let focused = 0
  class Element {
    isContentEditable = false
    control = false
    closest() { return this.control ? this : null }
  }
  const component = evaluate(compileScript(descriptor, { id: 'side-panel-test' }).content, name => {
    if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount() {}, watch() {} }
    if (name === '@shared/channels') return { IPC: {} }
    return {}
  }, {
    window: { parallax: {
      sidePanel: { onNavigate: () => () => {}, onVisibilityChanged: () => () => {} },
      onSettingsChanged: () => () => {},
    } },
    document: { documentElement: { dataset: {} }, querySelector: () => modal ? {} : null },
    HTMLElement: Element,
    MutationObserver: class {},
  }).default
  const state = component.setup({}, { expose() {} })
  state.navigationElement.value = { querySelector: () => ({ focus: () => focused++ }) }
  function press(key, overrides = {}) {
    const event = { key, target: new Element(), preventDefault() { this.defaultPrevented = true }, ...overrides }
    state.handleKeydown(event)
    return event
  }
  return { state, press, Element, modal: value => { modal = value }, focused: () => focused }
}

test('待办在 Task 之前，上下键按导航顺序循环并跟随焦点', async () => {
  const { state, press, focused } = fixture()
  assert.equal(state.page.value, 'todos')
  for (const expected of ['task', 'memory', 'artifacts', 'vault', 'usage', 'settings', 'todos']) {
    assert.equal(press('ArrowDown').defaultPrevented, true)
    assert.equal(state.page.value, expected)
  }
  press('ArrowUp')
  assert.equal(state.page.value, 'settings')
  await vue.nextTick()
  assert.equal(focused(), 8)
})

test('编辑控件、输入法、修饰键和模态窗口保留方向键操作', () => {
  const { state, press, Element, modal } = fixture()
  const input = new Element()
  input.control = true
  const editable = new Element()
  editable.isContentEditable = true
  for (const overrides of [{ target: input }, { target: editable }, { isComposing: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
    press('ArrowDown', overrides)
    assert.equal(state.page.value, 'todos')
  }
  modal(true)
  assert.equal(press('ArrowDown').defaultPrevented, undefined)
  assert.equal(state.page.value, 'todos')
})

test('Win 加反引号注册为切换资料窗口，保留当前页', () => {
  const hotkeys = new Map()
  const calls = []
  const shortcuts = evaluate(readFileSync('src/main/services/shortcuts.ts', 'utf8'), name => {
    if (name === 'electron') return { globalShortcut: { register: (key, handler) => { hotkeys.set(key, handler); return true } } }
    if (name.endsWith('/manager')) return { toggleSidePanel: (...args) => { calls.push(args) }, toggleSummon() {} }
    return { IPC: {} }
  })
  shortcuts.registerGlobalShortcuts()
  assert.ok(hotkeys.has('Control+`'))
  assert.ok(hotkeys.has('Super+`'))
  hotkeys.get('Super+`')()
  assert.deepEqual(calls, [[]])
})

test('资料窗口热键切换、失焦隐藏、重新聚焦保留与加载期间取消', () => {
  const timers = new Map()
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  let window
  let timerId = 0
  class Window extends EventEmitter {
    visible = false
    focused = false
    loading = false
    devTools = false
    constructor(bounds) {
      super()
      window = this
      this.bounds = bounds
      this.webContents = Object.assign(new EventEmitter(), {
        send() {}, invalidate() {}, isLoading: () => this.loading,
        isDevToolsOpened: () => this.devTools,
      })
    }
    isDestroyed() { return false }
    isVisible() { return this.visible }
    isFocused() { return this.focused }
    setAlwaysOnTop() {}
    getBounds() { return this.bounds }
    setBounds(bounds) { this.bounds = bounds }
    loadFile() { return Promise.resolve() }
    show() { this.visible = true }
    focus() { this.focused = true }
    hide() { this.visible = false; this.focused = false }
  }
  const manager = evaluate(readFileSync('src/main/windows/manager.ts', 'utf8'), name => {
    if (name === 'electron') return {
      app: { getAppPath: () => '.' }, BrowserWindow: Window, powerMonitor: new EventEmitter(),
      screen: { getCursorScreenPoint: () => ({ x: 500, y: 500 }), getDisplayNearestPoint: () => ({ workArea: area }) },
    }
    if (name === 'node:path') return require(name)
    if (name.endsWith('/registry')) return { APP_REGISTRY: [] }
    if (name.endsWith('/types')) return { ipcNamespaceArguments: () => [] }
    if (name.endsWith('/vault')) return { scheduleVaultAutoLock() {} }
    return { IPC: {} }
  }, {
    __dirname: '.', process: { env: {} },
    setTimeout: callback => { timers.set(++timerId, callback); return timerId },
    clearTimeout: id => timers.delete(id),
  })
  const flush = () => {
    const callbacks = [...timers.values()]
    timers.clear()
    callbacks.forEach(callback => callback())
  }
  manager.toggleSidePanel()
  assert.equal(window.visible, true)
  manager.toggleSidePanel()
  assert.equal(window.visible, false)
  manager.toggleSidePanel()
  window.focused = false
  window.emit('blur')
  flush()
  assert.equal(window.visible, false)
  manager.toggleSidePanel()
  window.focused = false
  window.emit('blur')
  window.focused = true
  flush()
  assert.equal(window.visible, true)
  window.devTools = true
  window.focused = false
  window.emit('blur')
  flush()
  assert.equal(window.visible, true)
  manager.closeSidePanel()
  window.loading = true
  manager.toggleSidePanel()
  manager.toggleSidePanel()
  window.webContents.emit('did-finish-load')
  assert.equal(window.visible, false)
})
