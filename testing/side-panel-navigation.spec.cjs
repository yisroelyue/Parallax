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
      sidePanel: { onNavigate: () => () => {}, onStateChanged: () => () => {} },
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

test('资料卡子视图：展开向附着侧加宽同一窗口并显示子视图，切换左右移动窗口，收起复原', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { workArea: area, bounds: area }
  class ViewContents extends EventEmitter {
    destroyed = false
    focused = false
    send() {}
    isDestroyed() { return this.destroyed }
    close() { this.destroyed = true }
    isLoading() { return false }
    loadFile() { return Promise.resolve() }
    loadURL() { return Promise.resolve() }
    focus() { this.focused = true }
    isFocused() { return this.focused }
  }
  class WebContentsView {
    constructor() {
      this.webContents = new ViewContents()
      this.bounds = { x: 0, y: 0, width: 0, height: 0 }
      this.visible = false
    }
    setBounds(bounds) { this.bounds = bounds }
    getBounds() { return this.bounds }
    setVisible(value) { this.visible = value }
    getVisible() { return this.visible }
    setBackgroundColor() {}
  }
  class Window extends EventEmitter {
    visible = false
    focused = false
    constructor(options) {
      super()
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.shape = null
      this.contentView = {
        children: [],
        addChildView: (view) => { this.contentView.children.push(view) },
        removeChildView: (view) => {
          const index = this.contentView.children.indexOf(view)
          if (index >= 0) this.contentView.children.splice(index, 1)
        },
      }
      this.webContents = Object.assign(new EventEmitter(), { send() {}, invalidate() {}, focus() {}, isFocused: () => false })
    }
    isDestroyed() { return false }
    isVisible() { return this.visible }
    isFocused() { return this.focused }
    getBounds() { return this.bounds }
    setBounds(bounds) { this.bounds = bounds }
    setShape(rects) { this.shape = rects }
    loadFile() { return Promise.resolve() }
    show() { this.visible = true }
    showInactive() { this.visible = true }
    focus() { this.focused = true }
    hide() { this.visible = false; this.focused = false }
    setOpacity() {}
  }
  const manager = evaluate(readFileSync('src/main/windows/manager.ts', 'utf8'), name => {
    if (name === 'electron') return {
      app: { getAppPath: () => '.' }, BrowserWindow: Window, WebContentsView,
      screen: {
        getCursorScreenPoint: () => ({ x: 500, y: 500 }),
        getDisplayNearestPoint: () => display,
        getDisplayMatching: () => display,
      },
    }
    if (name === 'node:path') return require(name)
    if (name.endsWith('/registry')) return { APP_REGISTRY: [] }
    if (name.endsWith('/types')) return { ipcNamespaceArguments: () => [] }
    if (name.endsWith('/summon')) return { SUMMON_CONVERSATION_WIDTH_RATIO: 0.35, SUMMON_PADDING_X: 16, SUMMON_PADDING_Y: 8, SUMMON_EXPANDED_TOP_OFFSET: 12 }
    if (name.endsWith('/vault')) return { scheduleVaultAutoLock() {}, lockVault() {} }
    return { IPC: {} }
  }, {
    __dirname: '.', process: { env: {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
  })
  manager.prepareSidePanel('right')
  manager.showConversation()
  const card = manager.getWindow('conversation')
  const view = manager.getSidePanelView()
  card.emit('ready-to-show')
  view.webContents.emit('did-finish-load')
  const conversation = { ...card.getBounds() }
  const panelWidth = manager.getSidePanelState().panelWidth
  assert.equal(view.getVisible(), false)
  manager.setSidePanelExpanded(true)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(view.getVisible(), true)
  assert.equal(card.getBounds().x, conversation.x)
  assert.equal(card.getBounds().width, conversation.width + panelWidth)
  assert.equal(view.getBounds().x, conversation.width - 16)
  manager.setSidePanelSide('left')
  assert.equal(card.getBounds().x, conversation.x - panelWidth)
  assert.equal(view.getBounds().x, 0)
  manager.closeSidePanel()
  assert.equal(manager.getSidePanelState().expanded, false)
  assert.equal(view.getVisible(), false)
  assert.deepEqual(card.getBounds(), conversation)
})
