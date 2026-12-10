import koffi from 'koffi'
import { virtualKey } from './keys.js'
import { waitMs } from './queue.js'

type Input = Record<string, unknown>
let native: { send: (count: number, events: Input[], size: number) => number; metrics: (index: number) => number; size: number } | undefined

function api() {
  if (process.platform !== 'win32') throw new Error('桌面键鼠工具仅支持 Windows')
  if (native) return native
  const user32 = koffi.load('user32.dll')
  const mouse = koffi.struct({ dx: 'long', dy: 'long', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' })
  const keyboard = koffi.struct({ wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' })
  const hardware = koffi.struct({ uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' })
  const input = koffi.struct('PROBE_INPUT', { type: 'uint32_t', u: koffi.union({ mi: mouse, ki: keyboard, hi: hardware }) })
  native = { send: user32.func('unsigned int __stdcall SendInput(unsigned int cInputs, PROBE_INPUT *pInputs, int cbSize)') as (count: number, events: Input[], size: number) => number, metrics: user32.func('int __stdcall GetSystemMetrics(int index)') as (index: number) => number, size: koffi.sizeof(input) }
  if (native.size !== 40) throw new Error(`INPUT 结构尺寸异常：${native.size}`)
  return native
}

function emit(events: Input[]) {
  const { send, size } = api()
  const count = send(events.length, events, size)
  if (count !== events.length) throw new Error(`SendInput 只注入 ${count}/${events.length} 个事件，可能受到权限限制`)
}

function key(vk: number, scan: number, flags: number): Input {
  return { type: 1, u: { ki: { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}
function mouse(flags: number, dx = 0, dy = 0, data = 0): Input {
  return { type: 0, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

export function typeText(text: string, signal?: AbortSignal) {
  for (let i = 0; i < text.length; i++) {
    signal?.throwIfAborted()
    const code = text.charCodeAt(i)
    emit([key(0, code, 0x4), key(0, code, 0x4 | 0x2)])
  }
}
export function pressKeys(names: string[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const keys = names.map(virtualKey)
  emit([...keys.map(code => key(code, 0, 0)), ...keys.reverse().map(code => key(code, 0, 0x2))])
}

export interface PhysicalPoint { x: number; y: number }
export function virtualBounds() {
  const { metrics } = api()
  return { x: metrics(76), y: metrics(77), width: metrics(78), height: metrics(79) }
}
export function moveTo(point: PhysicalPoint) {
  const area = virtualBounds()
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < area.x || point.y < area.y || point.x >= area.x + area.width || point.y >= area.y + area.height) throw new Error('鼠标坐标超出虚拟屏')
  const dx = Math.round((point.x - area.x) * 65535 / Math.max(1, area.width - 1))
  const dy = Math.round((point.y - area.y) * 65535 / Math.max(1, area.height - 1))
  emit([mouse(0x0001 | 0x8000 | 0x4000, dx, dy)])
}
export function click(button: 'left' | 'right' | 'middle', clicks: number, signal?: AbortSignal) {
  const flags = button === 'right' ? [0x8, 0x10] : button === 'middle' ? [0x20, 0x40] : [0x2, 0x4]
  for (let i = 0; i < clicks; i++) { signal?.throwIfAborted(); emit([mouse(flags[0]), mouse(flags[1])]) }
}
export async function drag(from: PhysicalPoint, to: PhysicalPoint, signal?: AbortSignal) {
  moveTo(from)
  signal?.throwIfAborted()
  emit([mouse(0x2)])
  try {
    for (let i = 1; i <= 10; i++) { signal?.throwIfAborted(); moveTo({ x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10 }); await waitMs(10, signal) }
  } finally { emit([mouse(0x4)]) }
}
export function scroll(amount: number) { emit([mouse(0x0800, 0, 0, Math.round(amount * 120))]) }
