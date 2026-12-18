import koffi from 'koffi'

/** Windows 原生文件列表；FileNameW 只保证返回第一个文件，不能用来读取多选。 */
export function readWindowsClipboardFiles(): string[] {
  if (process.platform !== 'win32') return []
  const user = koffi.load('user32.dll')
  const shell = koffi.load('shell32.dll')
  const open = user.func('int __stdcall OpenClipboard(void *owner)')
  const close = user.func('int __stdcall CloseClipboard()')
  const get = user.func('void * __stdcall GetClipboardData(unsigned int format)')
  const query = shell.func('unsigned int __stdcall DragQueryFileW(void *drop, unsigned int index, void *path, unsigned int size)')
  if (!open(null)) return []
  try {
    const drop = get(15) // CF_HDROP：由系统拥有，只读且不释放。
    if (!drop) return []
    const count = query(drop, 0xffffffff, null, 0)
    const paths: string[] = []
    for (let i = 0; i < count; i++) {
      const length = query(drop, i, null, 0)
      const buffer = Buffer.alloc((length + 1) * 2)
      if (query(drop, i, buffer, length + 1)) paths.push(buffer.toString('utf16le', 0, length * 2))
    }
    return paths
  } finally { close() }
}
