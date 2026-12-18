/** 精确匹配优先；失败时只忽略整行行首缩进，正文与行尾空白仍须一致。 */
export function replaceEditTarget(before: string, old: string, replacement: string, replaceAll = false): string | null {
  if (!old.trim()) throw new Error('Edit target 不能为空')
  if (before.includes(old)) {
    const count = before.split(old).length - 1
    if (count > 1 && !replaceAll) throw new Error(`Edit target is ambiguous (${count} occurrences; pass replaceAll:true to replace all)`)
    // 回调返回替换文本，避免 $&、$1 等被当作替换指令。
    return replaceAll ? before.split(old).join(replacement) : before.replace(old, () => replacement)
  }
  const lines = before.split('\n')
  const target = old.split('\n')
  const hits: number[] = []
  const withoutIndent = (line: string) => line.replace(/^[\t ]*/, '')
  for (let i = 0; i <= lines.length - target.length; i++) {
    if (target.every((line, j) => withoutIndent(line) === withoutIndent(lines[i + j]))) hits.push(i)
  }
  if (!hits.length) return null
  if (hits.length > 1 && !replaceAll) throw new Error(`Edit target is ambiguous (${hits.length} occurrences after indentation normalization; pass replaceAll:true to replace all)`)
  // 重叠块无法安全地同时替换。
  if (hits.some((hit, i) => i > 0 && hit < hits[i - 1] + target.length)) throw new Error('Edit target is ambiguous (overlapping matches)')
  const first = target.findIndex(line => line.trim())
  const oldIndent = target[first].match(/^[\t ]*/)![0]
  for (const hit of hits.reverse()) {
    const actualIndent = lines[hit + first].match(/^[\t ]*/)![0]
    const adjusted = replacement.split('\n').map(line => {
      if (!line.trim()) return line
      return line.startsWith(oldIndent) ? actualIndent + line.slice(oldIndent.length) : line
    })
    lines.splice(hit, target.length, ...adjusted)
  }
  return lines.join('\n')
}
