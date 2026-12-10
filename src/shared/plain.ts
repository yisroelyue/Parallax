/**
 * 递归展开为纯对象/数组。
 *
 * 渲染层的 `reactive`/`ref` 是 Proxy，而 IPC 参数在**进入 preload 之前的
 * contextBridge 层**就要被序列化：Proxy 会在那一层直接抛
 * 「An object could not be cloned.」，preload 里的处理根本来不及执行。
 *
 * 因此渲染层调用 IPC 前必须先 `toPlain()`；preload 侧再展开一次作为兜底
 * （例如显式方法被直接传代理时）。同一实现只留这一份。
 */
export function toPlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => toPlain(item)) as unknown as T
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = toPlain(item)
  }
  return result as T
}
