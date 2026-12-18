/** 验证主／副屏任务栏附属关系、重复绑定与 Explorer 重建期间的重试。 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

function fixture() {
  const state = { primary: 11n, secondary: 22n, owner: null, writes: [], fail: false, reject: false }
  const functions = {
    FindWindowW: () => state.primary,
    FindWindowExW: (_parent, after) => after ? null : state.secondary,
    GetWindowRect(handle, result) {
      Object.assign(result, { left: handle === state.primary ? 0 : 2000, top: 1900, right: handle === state.primary ? 2000 : 4000, bottom: 2000 })
      return true
    },
    GetWindow: () => state.owner,
    SetWindowLongPtrW(handle, index, owner) {
      if (state.fail) throw Error('Explorer 正在重启')
      state.writes.push({ handle, index, owner })
      if (!state.reject) state.owner = owner
      return 0
    },
  }
  const koffi = {
    struct: value => value, out: value => value, pointer: value => value,
    load: () => ({ func: declaration => functions[/\b(FindWindowW|FindWindowExW|GetWindowRect|GetWindow|SetWindowLongPtrW)\b/.exec(declaration)[1]] }),
  }
  const code = ts.transpileModule(readFileSync('src/main/windows/taskbar.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText
  const module = { exports: {} }
  const load = name => {
    if (name === 'koffi') return koffi
    if (name === 'electron') return { screen: {
      getDisplayMatching: area => ({ id: area.x < 1000 ? 1 : 2,
        bounds: { x: area.x < 1000 ? 0 : 1000, y: 0, width: 1000, height: 1000 },
        workArea: { x: area.x < 1000 ? 0 : 1000, y: 0, width: 1000, height: 950 } }),
      screenToDipRect: (_window, r) => ({ x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }),
    } }
    throw Error(name)
  }
  new Function('require', 'module', 'exports', 'process', code)(load, module, module.exports, { platform: 'win32', arch: 'x64' })
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(99n)
  const window = { isDestroyed: () => false, getNativeWindowHandle: () => handle }
  return { state, window, bind: module.exports.bindTaskbarOwner, bounds: module.exports.taskbarBounds }
}

test('只修改输入卡 owner，重复绑定不重复写入且不需要提层或抢焦点', () => {
  const { state, window, bind } = fixture()
  assert.equal(bind(window, { x: 0 }), true)
  assert.deepEqual(state.writes, [{ handle: 99n, index: -8, owner: 11n }])
  assert.equal(bind(window, { x: 0 }), true)
  assert.equal(state.writes.length, 1)
})

test('跨屏时绑定对应副屏任务栏，任务栏矩形由物理像素转 DIP', () => {
  const { state, window, bind, bounds } = fixture()
  assert.equal(bind(window, { x: 1000 }), true)
  assert.equal(state.owner, 22n)
  assert.deepEqual(bounds({ x: 1000 }), { x: 1000, y: 950, width: 1000, height: 50 })
})

test('任务栏消失、原生调用失败或未生效时返回失败，后续重试可恢复', () => {
  const { state, window, bind } = fixture()
  state.primary = null
  state.secondary = null
  assert.equal(bind(window, { x: 0 }), false)
  state.primary = 33n
  state.fail = true
  assert.equal(bind(window, { x: 0 }), false)
  state.fail = false
  state.reject = true
  assert.equal(bind(window, { x: 0 }), false)
  state.reject = false
  assert.equal(bind(window, { x: 0 }), true)
  assert.equal(state.owner, 33n)
})

test('已销毁窗口不触发原生写入', () => {
  const { state, window, bind } = fixture()
  window.isDestroyed = () => true
  assert.equal(bind(window, { x: 0 }), false)
  assert.equal(state.writes.length, 0)
})
