const NAMED: Record<string, number> = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b,
  enter: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, backspace: 0x08,
  delete: 0x2e, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, space: 0x20,
}
const SYMBOLS: Record<string, number> = {
  ';': 0xba, '=': 0xbb, ',': 0xbc, '-': 0xbd, '.': 0xbe,
  '/': 0xbf, '`': 0xc0, '[': 0xdb, '\\': 0xdc, ']': 0xdd, "'": 0xde,
}

export function virtualKey(name: string): number {
  const key = name.toLowerCase()
  if (NAMED[key] !== undefined) return NAMED[key]
  if (SYMBOLS[key] !== undefined) return SYMBOLS[key]
  if (/^[a-z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0)
  if (/^f(?:[1-9]|1[0-2])$/.test(key)) return 0x70 + Number(key.slice(1)) - 1
  throw new Error(`不支持的键名：${name}`)
}
