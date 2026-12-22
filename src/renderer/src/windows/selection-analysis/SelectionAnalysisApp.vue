<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { IconMaximize, IconMinus, IconX } from '@tabler/icons-vue'
import MarkdownView from '@renderer/components/MarkdownView.vue'

defineProps<{ selected: string | null }>()
const questionInput = ref<HTMLTextAreaElement | null>(null)
const question = ref('')
const result = ref('')
const error = ref('')
const loading = ref(false)

async function analyze(): Promise<void> {
  if (loading.value || !question.value.trim()) return
  result.value = error.value = ''
  loading.value = true
  try {
    const response = await window.parallax.session.analyze(question.value)
    result.value = response || '模型未返回文本内容。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

function onQuestionEnter(event: KeyboardEvent): void {
  if (event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void analyze()
}

function minimizeWindow(): void {
  void window.parallax.window.minimize()
}

function toggleMaximizeWindow(): void {
  void window.parallax.window.toggleMaximize()
}

function closeWindow(): void {
  void window.parallax.window.close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  if (event.target instanceof Element && event.target.closest('.md-mermaid-preview-window')) return
  closeWindow()
}

onMounted(() => {
  questionInput.value?.focus()
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="analysis-window">
    <header class="analysis-header drag-region">
      <span>分析选中内容</span>
      <div class="analysis-window-controls no-drag">
        <button type="button" aria-label="最小化" title="最小化" @click="minimizeWindow">
          <IconMinus :size="16" aria-hidden="true" />
        </button>
        <button type="button" aria-label="最大化或还原" title="最大化或还原" @click="toggleMaximizeWindow">
          <IconMaximize :size="16" aria-hidden="true" />
        </button>
        <button type="button" class="analysis-close" aria-label="关闭" title="关闭" @click="closeWindow">
          <IconX :size="16" aria-hidden="true" />
        </button>
      </div>
    </header>
    <main class="analysis-body" :aria-busy="loading">
      <template v-if="selected">
        <section class="analysis-source" aria-label="选中内容">
          <div>选中内容</div>
          <pre>{{ selected }}</pre>
        </section>
        <form class="analysis-form" @submit.prevent="analyze">
          <label for="analysis-question">你想了解什么？</label>
          <textarea id="analysis-question" ref="questionInput" v-model="question" rows="3" placeholder="例如：我想知道为什么：" :disabled="loading" @keydown.enter="onQuestionEnter" />
          <button class="analysis-submit" type="submit" :disabled="loading || !question.trim()">{{ loading ? '正在分析…' : '开始分析' }}</button>
        </form>
        <p v-if="loading" role="status">正在分析…</p>
        <p v-else-if="error" class="analysis-error" role="alert">分析失败：{{ error }}</p>
        <MarkdownView v-else-if="result" :text="result" />
      </template>
      <p v-else class="analysis-error" role="alert">选中内容加载失败，请关闭窗口后重试。</p>
    </main>
  </div>
</template>

<style scoped>
.analysis-window { height: 100%; display: flex; flex-direction: column; background: var(--surface); color: var(--ink); font-size: var(--font-size-chat-list); }
.analysis-header { display: flex; flex: none; align-items: center; justify-content: space-between; padding-left: 20px; user-select: none; }
.analysis-window-controls { display: flex; }
.analysis-window-controls button { display: grid; place-items: center; width: 42px; height: 36px; }
.analysis-window-controls button:hover, .analysis-window-controls button:focus-visible { background: var(--hover); outline: none; }
.analysis-window-controls .analysis-close:hover, .analysis-window-controls .analysis-close:focus-visible { background: var(--danger-soft); color: var(--danger); }
.analysis-body { flex: 1; min-height: 0; padding: 20px; overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
.analysis-form :focus { outline: none; }
.analysis-source { margin-bottom: 20px; color: var(--ink2); }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; padding: 12px; background: var(--sunken); border-radius: var(--radius-control); }
.analysis-error { color: var(--danger); }
.analysis-form { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; margin-bottom: 20px; }
textarea { box-sizing: border-box; width: 100%; padding: 10px 12px; resize: vertical; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--sunken); color: var(--ink); font: inherit; }
textarea::placeholder { color: var(--ink2); }
.analysis-submit { padding: 8px 14px; border-radius: var(--radius-control); background: var(--sunken); color: var(--ink); }
.analysis-submit:hover:not(:disabled), .analysis-submit:focus-visible { background: var(--hover); }
button:disabled { opacity: 0.5; cursor: default; }
</style>
