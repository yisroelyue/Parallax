import { screen, type BrowserWindow, type Rectangle } from 'electron'
import koffi from 'koffi'

let api: ReturnType<typeof createApi> | undefined

/** 只修改本应用窗口的 owner，不修改任务栏样式或注入资源管理器。 */
function createApi() {
  const user = koffi.load('user32.dll')
  const rect = koffi.struct({ left: 'long', top: 'long', right: 'long', bottom: 'long' })
  const pointerSuffix = process.arch === 'ia32' ? '' : 'Ptr'
  return {
    find: user.func('void * __stdcall FindWindowW(str16 className, str16 title)'),
    next: user.func('void * __stdcall FindWindowExW(void *parent, void *after, str16 className, str16 title)'),
    rect: user.func('GetWindowRect', 'bool', ['void *', koffi.out(koffi.pointer(rect))]),
    owner: user.func('void * __stdcall GetWindow(void *window, unsigned int command)'),
    setOwner: user.func(`intptr_t __stdcall SetWindowLong${pointerSuffix}W(void *window, int index, intptr_t owner)`),
  }
}

function native() { return api ??= createApi() }

function windowRect(handle: unknown): Rectangle | null {
  const bounds = { left: 0, top: 0, right: 0, bottom: 0 }
  if (!handle || !native().rect(handle, bounds)) return null
  return screen.screenToDipRect(null, {
    x: bounds.left, y: bounds.top,
    width: bounds.right - bounds.left, height: bounds.bottom - bounds.top,
  })
}

/** 每次重新查句柄，支持 Explorer 重建任务栏以及副屏任务栏。 */
function taskbarForArea(area: Rectangle): { handle: unknown; bounds: Rectangle } | null {
  if (process.platform !== 'win32') return null
  const display = screen.getDisplayMatching(area)
  const matches = (handle: unknown) => {
    const bounds = windowRect(handle)
    return bounds && screen.getDisplayMatching(bounds).id === display.id ? { handle, bounds } : null
  }
  const primary = matches(native().find('Shell_TrayWnd', null))
  if (primary) return primary
  let previous: unknown = null
  for (let count = 0; count < 32; count++) {
    previous = native().next(null, previous, 'Shell_SecondaryTrayWnd', null)
    if (!previous) break
    const result = matches(previous)
    if (result) return result
  }
  return null
}

/** 建立附属窗口关系，由系统维持层级；返回 false 时等待下一次定位重试。 */
export function bindTaskbarOwner(window: BrowserWindow, area: Rectangle): boolean {
  if (process.platform !== 'win32' || window.isDestroyed()) return false
  try {
    const taskbar = taskbarForArea(area)
    if (!taskbar) return false
    const buffer = window.getNativeWindowHandle()
    const handle = buffer.length === 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE())
    const owner = BigInt(String(taskbar.handle))
    if (String(native().owner(handle, 4)) === String(owner)) return true
    native().setOwner(handle, -8, owner)
    return String(native().owner(handle, 4)) === String(owner)
  } catch {
    // Explorer 正在重启或原生接口暂不可用时，保持独立置顶窗口。
    return false
  }
}

/** 任务栏矩形采用 DIP；自动隐藏或查询失败时回退到显示器底边。 */
export function taskbarBounds(area: Rectangle): Rectangle {
  const display = screen.getDisplayMatching(area)
  try {
    const bounds = taskbarForArea(area)?.bounds
    if (bounds && bounds.width > bounds.height && bounds.height > 8 &&
      bounds.y >= display.bounds.y && bounds.y + bounds.height <= display.bounds.y + display.bounds.height + 2) return bounds
  } catch {
    // 任务栏重建期间仍允许正常定位和输入。
  }
  const { bounds, workArea } = display
  const reserved = bounds.y + bounds.height - workArea.y - workArea.height
  const height = reserved > 8 ? reserved : 48
  return { x: bounds.x, y: bounds.y + bounds.height - height, width: bounds.width, height }
}
