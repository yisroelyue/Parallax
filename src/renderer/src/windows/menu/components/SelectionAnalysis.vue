<script setup lang="ts">
import { nextTick, onBeforeUnmount, onDeactivated, ref } from 'vue'
import { IconX } from '@tabler/icons-vue'
import MarkdownView from '../../../components/MarkdownView.vue'

const props = defineProps<{ entityKey: string }>()
const dialog = ref<HTMLDialogElement | null>(null)
const selected = ref('')
const result = ref('')
const error = ref('')
const loading = ref(false)
let requestId = ''
let generation = 0

/** 选区和菜单绑定在消息区域，输入框与其他面板沿用各自行为。 */
async function openMenu(event: MouseEvent): Promise<void> {
  const root = event.currentTarget as HTMLElement
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return
  const text = selection.toString()
  if (!text.trim()) return
  event.preventDefault()
  const current = ++generation
  try {
    const analyze = await window.parallax.session.selectionMenu(text)
    if (!analyze || current !== generation) return
    selected.value = text
    result.value = ''
    error.value = ''
    loading.value = true
    const id = crypto.randomUUID()
    requestId = id
    await nextTick()
    if (current !== generation) return
    dialog.value?.showModal()
    window.addEventListener('keydown', onKeydown, true)
    try {
      const response = await window.parallax.session.analyze(props.entityKey, text, id)
      if (requestId === id) result.value = response || '模型未返回文本内容。'
    } catch (cause) {
      if (requestId === id) error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (requestId === id) {
        loading.value = false
        requestId = ''
      }
    }
  } catch (cause) {
    console.error('打开选区菜单失败', cause)
  }
}

function close(): void {
  generation++
  const id = requestId
  requestId = ''
  if (id) void window.parallax.session.cancelAnalysis(id).catch(() => {})
  loading.value = false
  selected.value = result.value = error.value = ''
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
        <button type="button" aria-label="关闭分析" autofocus @click="close"><IconX :size="18" /></button>
      </header>
      <div class="analysis-body" :aria-busy="loading">
        <details class="analysis-source">
          <summary>选中内容</summary>
          <pre>{{ selected }}</pre>
        </details>
        <p v-if="loading" role="status">正在分析…</p>
        <p v-else-if="error" class="analysis-error" role="alert">分析失败：{{ error }}</p>
        <MarkdownView v-else :text="result" />
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.selection-analysis { box-sizing: border-box; width: min(760px, calc(100vw - 48px)); height: 70vh; max-height: calc(100vh - 48px); padding: 0; overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--surface); color: var(--ink); box-shadow: var(--shadow-pop); font-family: var(--font-ui); font-size: var(--font-size-chat-list); }
.selection-analysis[open] { display: flex; flex-direction: column; }
.selection-analysis::backdrop { background: var(--dialog-overlay); }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--line-soft); }
h2 { margin: 0 0 6px; font-size: var(--font-size-chat-list); font-weight: 600; }
button { display: grid; place-items: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); cursor: pointer; }
button:hover { background: var(--sunken); color: var(--ink); }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.analysis-body { flex: 1; min-height: 0; padding: 20px; overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
.analysis-source { margin-bottom: 20px; color: var(--ink2); }
summary { cursor: pointer; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; padding: 12px; background: var(--sunken); border-radius: var(--radius-control); }
.analysis-error { color: var(--danger); }
</style>
