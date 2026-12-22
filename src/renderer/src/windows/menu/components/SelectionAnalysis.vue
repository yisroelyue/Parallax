<script setup lang="ts">
import { nextTick, onBeforeUnmount, onDeactivated, ref } from 'vue'
import { IconX } from '@tabler/icons-vue'
import MarkdownView from '../../../components/MarkdownView.vue'

const props = defineProps<{ entityKey: string }>()
const dialog = ref<HTMLDialogElement | null>(null)
const selected = ref('')
const question = ref('')
const result = ref('')
const error = ref('')
const loading = ref(false)
let requestId = ''
let generation = 0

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

/** 选区和菜单绑定在消息区域，输入框与其他面板沿用各自行为。 */
async function openMenu(event: MouseEvent): Promise<void> {
  const root = event.currentTarget as HTMLElement
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return
  const text = getSelectedText(selection)
  if (!text.trim()) return
  event.preventDefault()
  const current = ++generation
  try {
    const analyze = await window.parallax.session.selectionMenu(text)
    if (!analyze || current !== generation) return
    selected.value = text
    question.value = ''
    result.value = ''
    error.value = ''
    loading.value = false
    await nextTick()
    if (current !== generation) return
    dialog.value?.showModal()
    window.addEventListener('keydown', onKeydown, true)
  } catch (cause) {
    console.error('打开选区菜单失败', cause)
  }
}

async function analyze(): Promise<void> {
  if (loading.value || !question.value.trim()) return
  const id = crypto.randomUUID()
  requestId = id
  result.value = error.value = ''
  loading.value = true
  try {
    const response = await window.parallax.session.analyze(props.entityKey, selected.value, id, question.value)
    if (requestId === id) result.value = response || '模型未返回文本内容。'
  } catch (cause) {
    if (requestId === id) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (requestId === id) {
      loading.value = false
      requestId = ''
    }
  }
}

function onQuestionEnter(event: KeyboardEvent): void {
  if (event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void analyze()
}

function close(): void {
  generation++
  const id = requestId
  requestId = ''
  if (id) void window.parallax.session.cancelAnalysis(id).catch(() => {})
  loading.value = false
  selected.value = question.value = result.value = error.value = ''
  window.removeEventListener('keydown', onKeydown, true)
  if (dialog.value?.open) dialog.value.close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopImmediatePropagation()
  close()
}

function onBackdrop(event: MouseEvent): void {
  const element = dialog.value
  if (!element || event.target !== element) return
  const rect = element.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
}

onDeactivated(close)
onBeforeUnmount(close)
defineExpose({ openMenu })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="selection-analysis" aria-label="分析选中内容" @cancel.prevent="close" @close="close" @click="onBackdrop">
      <header>
        <div>
          <h2>分析选中内容</h2>
        </div>
        <button type="button" aria-label="关闭分析" @click="close"><IconX :size="18" /></button>
      </header>
      <div class="analysis-body" :aria-busy="loading">
        <section class="analysis-source" aria-label="选中内容">
          <div>选中内容</div>
          <pre>{{ selected }}</pre>
        </section>
        <form class="analysis-form" @submit.prevent="analyze">
          <label for="analysis-question">你想了解什么？</label>
          <textarea id="analysis-question" v-model="question" rows="3" placeholder="例如：我想知道为什么：" autofocus :disabled="loading" @keydown.enter="onQuestionEnter" />
          <button class="analysis-submit" type="submit" :disabled="loading || !question.trim()">{{ loading ? '正在分析…' : '开始分析' }}</button>
        </form>
        <p v-if="loading" role="status">正在分析…</p>
        <p v-else-if="error" class="analysis-error" role="alert">分析失败：{{ error }}</p>
        <MarkdownView v-else-if="result" :text="result" />
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.selection-analysis { box-sizing: border-box; width: min(760px, calc(100vw - 48px)); height: 70vh; max-height: calc(100vh - 48px); padding: 0; overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--surface); color: var(--ink); box-shadow: var(--shadow-pop); font-family: var(--font-ui); font-size: var(--font-size-chat-list); }
.selection-analysis[open] { display: flex; flex-direction: column; }
.selection-analysis::backdrop { background: var(--dialog-overlay); }
.selection-analysis:focus,
.selection-analysis :deep(:focus) { outline: none; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--line-soft); }
h2 { margin: 0 0 6px; font-size: var(--font-size-chat-list); font-weight: 600; }
button { display: grid; place-items: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); cursor: pointer; }
button:hover { background: var(--sunken); color: var(--ink); }
.analysis-body { flex: 1; min-height: 0; padding: 20px; overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
.analysis-source { margin-bottom: 20px; color: var(--ink2); }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; padding: 12px; background: var(--sunken); border-radius: var(--radius-control); }
.analysis-error { color: var(--danger); }
.analysis-form { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; margin-bottom: 20px; }
textarea { box-sizing: border-box; width: 100%; padding: 10px 12px; resize: vertical; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--sunken); color: var(--ink); font: inherit; }
textarea::placeholder { color: var(--ink2); }
.analysis-submit { width: auto; height: auto; padding: 8px 14px; background: var(--sunken); color: var(--ink); }
button:disabled { opacity: 0.5; cursor: default; }
</style>
