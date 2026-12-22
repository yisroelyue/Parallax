import { onBeforeUnmount, onDeactivated } from 'vue'

function formulaAt(node: Node): Element | null {
  return (node instanceof Element ? node : node.parentElement)?.closest('eq, eqn') ?? null
}

/** 公式按整体提取 TeX，避免同时读入 KaTeX 的 MathML 和显示层。 */
function getSelectedText(selection: Selection): string {
  const range = selection.getRangeAt(0).cloneRange()
  const startFormula = formulaAt(range.startContainer)
  const endFormula = formulaAt(range.endContainer)
  if (startFormula) range.setStartBefore(startFormula)
  if (endFormula) range.setEndAfter(endFormula)

  const fragment = range.cloneContents()
  const formulas = fragment.querySelectorAll('eq, eqn')
  if (!formulas.length) return selection.toString()

  for (const formula of formulas) {
    const source = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    if (source == null) continue
    formula.textContent = formula.localName === 'eqn' ? `\n$$\n${source.trim()}\n$$\n` : `$${source}$`
  }
  return fragment.textContent ?? ''
}

export function useSelectionAnalysis(entityKey: () => string): (event: MouseEvent) => Promise<void> {
  let generation = 0
  let windowId: string | undefined

  function close(): void {
    generation++
    if (!windowId) return
    void window.parallax.session.closeAnalysis(windowId).catch(() => {})
    windowId = undefined
  }

  onDeactivated(close)
  onBeforeUnmount(close)

  return async (event) => {
    const root = event.currentTarget as HTMLElement
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return
    const text = getSelectedText(selection)
    if (!text.trim()) return
    event.preventDefault()
    const current = ++generation
    const key = entityKey()
    try {
      const analyze = await window.parallax.session.selectionMenu(text)
      if (!analyze || current !== generation) return
      windowId = crypto.randomUUID()
      await window.parallax.session.openAnalysis(windowId, key, text)
    } catch (cause) {
      console.error('打开选区分析失败', cause)
    }
  }
}
