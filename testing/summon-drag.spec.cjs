/** 验证对话卡显隐、资料卡附着布局与首次打开时的事件交付。 */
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
  const timeouts = new Map()
  let nextTimeout = 0
  class ViewContents extends EventEmitter {
    destroyed = false
    focused = false
    sent = []
    send(channel, value) { this.sent.push([channel, value]) }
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
      this.backgroundColor = ''
    }
    setBounds(bounds) { this.bounds = bounds }
    getBounds() { return this.bounds }
    setVisible(value) { this.visible = value }
    getVisible() { return this.visible }
    setBackgroundColor(color) { this.backgroundColor = color }
  }
  class Window extends EventEmitter {
    destroyed = false
    visible = false
    focused = false
    sent = []
    boundsWrites = 0
    shape = null
    opacity = 1
    showOpacities = []
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.contentView = {
        children: [],
        addChildView: (view) => { this.contentView.children.push(view) },
        removeChildView: (view) => {
          const index = this.contentView.children.indexOf(view)
          if (index >= 0) this.contentView.children.splice(index, 1)
        },
      }
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, value) => { this.sent.push([channel, value]) },
        isDevToolsOpened: () => false,
        focus: () => { this.webContents.focused = true },
        isFocused: () => Boolean(this.webContents.focused),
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
    setShape(rects) { this.shape = rects }
    getBounds() { return this.bounds }
    loadFile() { return Promise.resolve() }
    showInactive() { this.visible = true }
    show() { this.showOpacities.push(this.opacity); this.visible = true; this.focused = true }
    focus() { this.focused = true }
    hide() { this.visible = false; this.focused = false }
  }
  const manager = evaluate('src/main/windows/manager.ts', name => {
    if (name === 'electron') return {
      app: { getAppPath: () => '.' }, BrowserWindow: Window, WebContentsView, powerMonitor: new EventEmitter(),
      screen: { getPrimaryDisplay: () => display,
        getDisplayMatching: bounds => bounds.x + bounds.width / 2 < 0 ? secondaryDisplay : display,
        getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 500, y: 500 }) },
    }
    if (name === 'node:path') return require(name)
    if (name.endsWith('/summon')) return constants
    if (name.endsWith('/channels')) return { IPC }
    if (name.endsWith('/registry')) return { APP_REGISTRY: [] }
    if (name.endsWith('/types')) return { ipcNamespaceArguments: () => [] }
    if (name.endsWith('/vault')) return { lockVault() {}, scheduleVaultAutoLock() {} }
    return {}
  }, {
    __dirname: '.', process: { env: {}, platform },
    setTimeout: callback => { timeouts.set(++nextTimeout, callback); return nextTimeout },
    clearTimeout: id => timeouts.delete(id),
  })
  return { manager, timeouts, IPC, secondaryArea }
}

test('Windows 对话窗每次透明显示，快速收起后只恢复当前唤起的透明度', () => {
  const { manager, timeouts } = fixture('win32')
  manager.toggleConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  assert.deepEqual(card.showOpacities, [0])
  assert.equal(timeouts.size, 1)
  manager.toggleConversation()
  assert.equal(timeouts.size, 0)

  manager.toggleConversation()
  assert.equal(card.opacity, 0)
  assert.equal(timeouts.size, 1)
  const [id, reveal] = timeouts.entries().next().value
  timeouts.delete(id)
  reveal()
  assert.equal(card.opacity, 1)

  manager.toggleConversation()
  manager.toggleConversation()
  assert.deepEqual(card.showOpacities, [0, 0, 0])
})

test('预加载对话窗保持隐藏，热键打开并在重开后保留拖动位置', () => {
  const { manager, IPC } = fixture()
  const card = manager.prepareConversation()
  card.emit('ready-to-show')
  assert.equal(card.isVisible(), false)
  manager.toggleConversation()
  assert.ok(card.isVisible() && card.isFocused())
  assert.ok(card.getBounds().width > 1920 * 0.35)
  assert.ok(card.getBounds().height <= 1040)

  const moved = { ...card.getBounds(), x: 110 }
  card.setBounds(moved)
  card.blur()
  manager.toggleConversation()
  assert.ok(card.isVisible() && card.isFocused())
  manager.toggleConversation()
  assert.equal(card.isVisible(), false)
  assert.ok(card.sent.some(([channel]) => channel === IPC.conversationHidden))
  manager.toggleConversation()
  assert.equal(manager.getWindow('conversation'), card)
  assert.deepEqual(card.getBounds(), moved)
})

test('首次加载期间再次按热键取消显示，关闭事件只隐藏对话窗', () => {
  const { manager } = fixture()
  manager.toggleConversation()
  const card = manager.getWindow('conversation')
  manager.toggleConversation()
  card.emit('ready-to-show')
  assert.equal(card.isVisible(), false)
  manager.toggleConversation()
  let prevented = false
  card.emit('close', { preventDefault() { prevented = true } })
  assert.ok(prevented && !card.isVisible())
})

test('首次打开时等对话渲染层就绪后按顺序交付入口事件', () => {
  const { manager, IPC } = fixture()
  const attachment = { name: '示例.png' }
  const task = { type: 'task.open', payload: {} }
  manager.sendToConversation(IPC.attachmentsClipboardPush, attachment)
  manager.sendToConversation(IPC.agentEvent, task)
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const deliveries = () => card.sent.filter(([channel]) =>
    channel !== IPC.conversationFocusInput && channel !== IPC.sidePanelStateChanged)
  assert.deepEqual(deliveries(), [])
  manager.markConversationReady(card)
  manager.sendToConversation(IPC.attachmentsClipboardPush, attachment)
  assert.deepEqual(deliveries(), [
    [IPC.attachmentsClipboardPush, attachment],
    [IPC.agentEvent, task],
    [IPC.attachmentsClipboardPush, attachment],
  ])
})

test('选区分析在副屏对话旁打开，替换和关闭均不影响对话窗', async () => {
  const { manager, secondaryArea } = fixture()
  manager.toggleConversation()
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
  manager.toggleConversation()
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

test('资料卡作为对话窗口内的子视图：展开向附着侧加宽窗口并显示子视图，对话卡屏幕位置不变', () => {
  const { manager } = fixture()
  manager.showConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const view = manager.getSidePanelView()
  assert.ok(view)
  view.webContents.emit('did-finish-load')
  const collapsed = { ...card.getBounds() }
  const panelWidth = manager.getSidePanelState().panelWidth
  assert.ok(panelWidth > 0)
  assert.equal(view.getVisible(), false)
  // 收起态：窗口只包住对话卡与两侧留白，资料卡子视图不可见。
  assert.deepEqual(view.getBounds(), {
    x: collapsed.width - 16,
    y: 0,
    width: panelWidth + 16,
    height: collapsed.height,
  })
  assert.equal(card.contentView.children.includes(view), true)

  manager.toggleSidePanel()
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(manager.getSidePanelState().side, 'right')
  assert.equal(view.getVisible(), true)
  // 右侧展开：窗口向右加宽一个资料卡宽度，对话卡所在左缘不动。
  assert.deepEqual(card.getBounds(), {
    x: collapsed.x,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  })
  assert.deepEqual(view.getBounds(), {
    x: collapsed.width - 16,
    y: 0,
    width: panelWidth + 16,
    height: collapsed.height,
  })

  // 左侧展开：窗口向左扩一个资料卡宽度，对话卡对应的右半窗口几何保持原位。
  manager.setSidePanelSide('left')
  assert.deepEqual(card.getBounds(), {
    x: collapsed.x - panelWidth,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  })
  assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: panelWidth + 16, height: collapsed.height })

  manager.setSidePanelSide('right')
  assert.deepEqual(card.getBounds(), {
    x: collapsed.x,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  })
  manager.setSidePanelExpanded(false)
  assert.equal(view.getVisible(), false)
  assert.deepEqual(card.getBounds(), collapsed)
})

test('全屏铺满工作区并自动展开资料卡，退出与隐藏后恢复原几何与展开状态', () => {
  const { manager } = fixture()
  manager.showConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const view = manager.getSidePanelView()
  view.webContents.emit('did-finish-load')
  const collapsed = { ...card.getBounds() }
  const panelWidth = manager.getSidePanelState().panelWidth

  assert.equal(manager.toggleConversationFullscreen(), true)
  assert.equal(manager.getSidePanelState().fullscreen, true)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(view.getVisible(), true)
  assert.deepEqual(card.getBounds(), { x: 0, y: 0, width: 1920, height: 1040 })
  // 全屏贴满工作区：不留四周透明留白，对话卡占资料卡以外全部宽度。
  assert.equal(manager.getSidePanelState().cardWidth, 1920 - panelWidth)
  assert.deepEqual(view.getBounds(), {
    x: 1920 - panelWidth,
    y: 0,
    width: panelWidth,
    height: 1040,
  })

  // 全屏内切换附着侧只移动子视图，窗口保持铺满工作区；且不允许单独收起资料卡。
  manager.setSidePanelSide('left')
  assert.deepEqual(card.getBounds(), { x: 0, y: 0, width: 1920, height: 1040 })
  assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: panelWidth, height: 1040 })
  manager.setSidePanelExpanded(false)
  assert.equal(manager.getSidePanelState().expanded, true)

  // 退出全屏：还原进入前的对话卡位置与卡片宽度，资料卡保持展开不自动收起。
  assert.equal(manager.toggleConversationFullscreen(), false)
  assert.equal(manager.getSidePanelState().fullscreen, false)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(view.getVisible(), true)
  assert.equal(manager.getSidePanelState().cardWidth, collapsed.width - 32)
  const expandedLeft = {
    x: collapsed.x - panelWidth,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  }
  assert.deepEqual(card.getBounds(), expandedLeft)
  assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: panelWidth + 16, height: collapsed.height })

  // 全屏状态下隐藏对话窗口同样退出全屏并恢复普通展开布局。
  manager.toggleConversationFullscreen()
  manager.toggleConversation()
  assert.equal(card.isVisible(), false)
  assert.equal(manager.getSidePanelState().fullscreen, false)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.deepEqual(card.getBounds(), expandedLeft)
})

test('全屏拖动标题区退出全屏并继续拖动恢复后的窗口', () => {
  const { manager } = fixture()
  manager.showConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const view = manager.getSidePanelView()
  view.webContents.emit('did-finish-load')
  const collapsed = { ...card.getBounds() }
  const panelWidth = manager.getSidePanelState().panelWidth
  manager.toggleConversationFullscreen()
  assert.equal(manager.getSidePanelState().fullscreen, true)

  const first = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  card.emit('will-move', first, { x: 12, y: 6, width: 1920, height: 1040 })
  assert.equal(first.defaultPrevented, true)
  assert.equal(manager.getSidePanelState().fullscreen, false)
  // 退出全屏后资料卡保持展开，拖动按普通展开窗口的几何平移。
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(view.getVisible(), true)
  const expanded = {
    x: collapsed.x,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  }
  assert.deepEqual(card.getBounds(), { ...expanded, x: expanded.x + 12, y: expanded.y + 6 })

  const second = { preventDefault() { this.defaultPrevented = true } }
  card.emit('will-move', second, { x: 40, y: -4, width: 1920, height: 1040 })
  assert.deepEqual(card.getBounds(), { ...expanded, x: expanded.x + 40, y: expanded.y - 4 })

  // 之后的普通拖动不再被全屏拖动逻辑拦截。
  const normal = { preventDefault() { this.defaultPrevented = true } }
  card.emit('will-move', normal, { x: 100, y: 100, width: collapsed.width + panelWidth, height: collapsed.height })
  assert.equal(normal.defaultPrevented, undefined)
})

test('拖动展开后的窗口后切换附着侧仍保持对话卡当前位置，隐藏对话窗口保留资料卡展开状态', () => {
  const { manager } = fixture()
  manager.showConversation()
  const card = manager.getWindow('conversation')
  card.emit('ready-to-show')
  const view = manager.getSidePanelView()
  view.webContents.emit('did-finish-load')
  const collapsed = { ...card.getBounds() }
  const panelWidth = manager.getSidePanelState().panelWidth
  manager.setSidePanelExpanded(true)
  // 拖动展开状态的窗口：系统整体移动同一个窗口，两个页面天然同步。
  const draggedX = collapsed.x + 120
  card.setBounds({ ...card.getBounds(), x: draggedX })
  manager.setSidePanelSide('left')
  assert.equal(card.getBounds().x, draggedX - panelWidth)
  assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: panelWidth + 16, height: collapsed.height })

  manager.toggleConversation()
  assert.equal(card.isVisible(), false)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(manager.getSidePanelState().conversationVisible, false)
  assert.equal(view.getVisible(), true)
  // 隐藏同一窗口不会改资料卡布局，再次唤出保持展开状态与原几何。
  assert.deepEqual(card.getBounds(), {
    x: draggedX - panelWidth,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  })
  manager.toggleConversation()
  assert.equal(card.isVisible(), true)
  assert.equal(manager.getSidePanelState().expanded, true)
  assert.equal(manager.getSidePanelState().conversationVisible, true)
  assert.equal(view.getVisible(), true)
  assert.deepEqual(card.getBounds(), {
    x: draggedX - panelWidth,
    y: collapsed.y,
    width: collapsed.width + panelWidth,
    height: collapsed.height,
  })
})
