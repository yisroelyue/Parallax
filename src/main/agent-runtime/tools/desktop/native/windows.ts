import koffi from 'koffi'
import { pressKeys } from './input.js'

export interface WindowInfo { hwnd: string; title: string; pid: number; process: string; rect: { x: number; y: number; width: number; height: number }; minimized: boolean; foreground: boolean }
let api: ReturnType<typeof createApi> | undefined
function createApi() {
  if (process.platform !== 'win32') throw new Error('桌面窗口工具仅支持 Windows')
  const user = koffi.load('user32.dll')
  const kernel = koffi.load('kernel32.dll')
  const dwm = koffi.load('dwmapi.dll')
  const HANDLE = koffi.pointer('PROBE_HANDLE', koffi.opaque())
  koffi.alias('PROBE_HWND', HANDLE)
  const RECT = koffi.struct('PROBE_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' })
  koffi.proto('bool __stdcall PROBE_ENUMPROC(PROBE_HWND hwnd, intptr_t param)')
  return {
    enumWindows: user.func('bool __stdcall EnumWindows(PROBE_ENUMPROC *callback, intptr_t param)') as (cb: (hwnd: unknown) => boolean, param: number) => boolean,
    visible: user.func('bool __stdcall IsWindowVisible(PROBE_HWND hwnd)') as (hwnd: unknown) => boolean,
    iconic: user.func('bool __stdcall IsIconic(PROBE_HWND hwnd)') as (hwnd: unknown) => boolean,
    title: user.func('int __stdcall GetWindowTextW(PROBE_HWND hwnd, _Out_ uint16_t *text, int max)') as (hwnd: unknown, buf: Buffer, max: number) => number,
    pid: user.func('uint32_t __stdcall GetWindowThreadProcessId(PROBE_HWND hwnd, _Out_ uint32_t *pid)') as (hwnd: unknown, pid: number[]) => number,
    foreground: user.func('PROBE_HWND __stdcall GetForegroundWindow(void)') as () => unknown,
    restore: user.func('bool __stdcall ShowWindow(PROBE_HWND hwnd, int command)') as (hwnd: unknown, command: number) => boolean,
    focus: user.func('bool __stdcall SetForegroundWindow(PROBE_HWND hwnd)') as (hwnd: unknown) => boolean,
    rect: dwm.func('int __stdcall DwmGetWindowAttribute(PROBE_HWND hwnd, uint32_t attribute, _Out_ PROBE_RECT *rect, uint32_t size)') as (hwnd: unknown, attr: number, rect: Record<string, number>, size: number) => number,
    rectSize: koffi.sizeof(RECT),
    openProcess: kernel.func('PROBE_HWND __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)') as (access: number, inherit: boolean, pid: number) => unknown,
    processName: kernel.func('bool __stdcall QueryFullProcessImageNameW(PROBE_HWND process, uint32_t flags, _Out_ uint16_t *name, _Inout_ uint32_t *size)') as (process: unknown, flags: number, name: Buffer, size: number[]) => boolean,
    close: kernel.func('bool __stdcall CloseHandle(PROBE_HWND handle)') as (handle: unknown) => boolean,
    currentThread: kernel.func('uint32_t __stdcall GetCurrentThreadId(void)') as () => number,
    attachInput: user.func('bool __stdcall AttachThreadInput(uint32_t from, uint32_t to, bool attach)') as (from: number, to: number, attach: boolean) => boolean,
  }
}
function native() { return api ??= createApi() }
function handleText(hwnd: unknown): string { return String(hwnd) }
function readTitle(hwnd: unknown): string {
  const buf = Buffer.alloc(512)
  const len = native().title(hwnd, buf, 256)
  return len > 0 ? buf.toString('utf16le', 0, len * 2).slice(0, 60) : ''
}
export function foregroundHandle(): string { return handleText(native().foreground()) }

/**
 * 把焦点还给指定窗口句柄。
 * Windows 对 SetForegroundWindow 有限制，直接失败时沿用 focusWindow 的
 * AttachThreadInput + Alt 兜底；返回是否真正切换成功。
 */
export function focusHandle(handle: string): boolean {
  if (process.platform !== 'win32' || !handle || handle === '0' || handle === 'null') return false
  let hwnd: bigint
  try {
    hwnd = BigInt(handle)
  } catch {
    return false
  }
  const n = native()
  n.focus(hwnd)
  if (handleText(n.foreground()) === handle) return true
  const foreground = n.foreground()
  const foregroundThread = foreground ? n.pid(foreground, [0]) : 0
  const currentThread = n.currentThread()
  const attached = foregroundThread > 0 && n.attachInput(currentThread, foregroundThread, true)
  try {
    pressKeys(['alt'])
    n.focus(hwnd)
  } finally {
    if (attached) n.attachInput(currentThread, foregroundThread, false)
  }
  return handleText(n.foreground()) === handle
}
function enumerateWindows(limit: number): WindowInfo[] {
  const n = native()
  const found: WindowInfo[] = []
  const foreground = foregroundHandle()
  n.enumWindows(hwnd => {
    if (found.length >= limit) return false
    if (!n.visible(hwnd)) return true
    const title = readTitle(hwnd)
    if (!title) return true
    const pid = [0]
    n.pid(hwnd, pid)
    const rect: Record<string, number> = {}
    n.rect(hwnd, 9, rect, n.rectSize)
    let process = ''
    const handle = n.openProcess(0x1000, false, pid[0])
    if (handle) {
      try {
        const buf = Buffer.alloc(1024)
        const size = [512]
        if (n.processName(handle, 0, buf, size)) process = buf.toString('utf16le', 0, size[0] * 2).split('\\').pop() ?? ''
      } finally { n.close(handle) }
    }
    found.push({ hwnd: handleText(hwnd), title, pid: pid[0], process, rect: { x: rect.left ?? 0, y: rect.top ?? 0, width: (rect.right ?? 0) - (rect.left ?? 0), height: (rect.bottom ?? 0) - (rect.top ?? 0) }, minimized: n.iconic(hwnd), foreground: handleText(hwnd) === foreground })
    return true
  }, 0)
  return found
}
export function listWindows(): WindowInfo[] { return enumerateWindows(20) }
export function focusWindow(title?: string, handle?: string): WindowInfo {
  if (!title && !handle) throw new Error('必须提供 title 或 hwnd')
  const target = enumerateWindows(1000).find(item => handle ? item.hwnd === handle : item.title.toLowerCase().includes(title!.toLowerCase()))
  if (!target) throw new Error('找不到目标窗口')
  const n = native()
  const hwnd = BigInt(target.hwnd)
  if (target.minimized) n.restore(hwnd, 9)
  n.focus(hwnd)
  let focused = enumerateWindows(1000).find(item => item.hwnd === target.hwnd)
  if (!focused?.foreground) {
    const foreground = n.foreground()
    const foregroundThread = foreground ? n.pid(foreground, [0]) : 0
    const currentThread = n.currentThread()
    const attached = foregroundThread > 0 && n.attachInput(currentThread, foregroundThread, true)
    try {
      pressKeys(['alt'])
      n.focus(hwnd)
    } finally { if (attached) n.attachInput(currentThread, foregroundThread, false) }
    focused = enumerateWindows(1000).find(item => item.hwnd === target.hwnd)
  }
  if (!focused?.foreground) throw new Error('系统未允许聚焦目标窗口；请手动点击目标窗口后重试')
  return focused
}
