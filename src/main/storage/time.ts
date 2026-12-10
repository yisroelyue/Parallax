/**
 * 时间戳比较工具。
 *
 * Flutter 版用 `DateTime.now().toIso8601String()` 写盘（本地时间、无时区后缀），
 * Electron 版写 `toISOString()`（UTC、带 Z）。两种字符串直接按字典序比较会排错，
 * 必须解析成毫秒数——JS 与 Dart 都把“无时区”的 ISO 串按本地时间解释，语义一致。
 */

/** 解析失败按 0 处理，避免单个脏数据打乱整体排序。 */
export function timeValue(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}
