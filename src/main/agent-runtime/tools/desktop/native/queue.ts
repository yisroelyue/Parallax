/** 桌面输入与截屏共用一条队列，避免并行工具交错。 */
let tail: Promise<unknown> = Promise.resolve()

export function desktopQueue<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  const result = tail.catch(() => undefined).then(() => {
    signal?.throwIfAborted()
    return work()
  })
  tail = result.catch(() => undefined)
  return result
}

export function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve() }, ms)
    const aborted = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('任务已取消')) }
    signal?.addEventListener('abort', aborted, { once: true })
  })
}
