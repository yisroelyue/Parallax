/** 根据实际排版判断首尾行，包含 textarea 自动折行；有选区时保留原生操作。 */
export function isHistoryBoundary(input: HTMLTextAreaElement | null, delta: number): boolean {
  if (!input || input.selectionStart !== input.selectionEnd) return false
  const position = input.selectionStart
  if (delta < 0 && position === 0) return true
  if (delta > 0 && position === input.value.length) return true
  const style = getComputedStyle(input)
  const mirror = document.createElement('div')
  for (const property of ['font', 'lineHeight', 'letterSpacing', 'wordSpacing', 'padding', 'textIndent', 'tabSize', 'wordBreak', 'overflowWrap'] as const) {
    mirror.style[property] = style[property]
  }
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none',
    boxSizing: 'border-box', width: `${input.clientWidth}px`,
    whiteSpace: input.wrap === 'off' ? 'pre' : 'pre-wrap', overflowWrap: 'break-word',
  })
  const marker = () => {
    const span = document.createElement('span')
    span.textContent = '\u200b'
    return span
  }
  const start = marker(), caret = marker(), end = marker()
  mirror.append(start, input.value.slice(0, position), caret, input.value.slice(position), end)
  document.body.append(mirror)
  try {
    const edge = delta < 0 ? start : end
    return Math.abs(caret.getBoundingClientRect().top - edge.getBoundingClientRect().top) < 1
  } finally { mirror.remove() }
}
