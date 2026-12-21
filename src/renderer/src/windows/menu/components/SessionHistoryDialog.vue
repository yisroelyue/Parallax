<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { IconArrowRight, IconRefresh, IconSearch, IconX } from '@tabler/icons-vue'
import type { AgentSessionHistoryItem } from '@shared/session'

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const items = ref<AgentSessionHistoryItem[]>([])
const search = ref('')
const error = ref('')
const loading = ref(true)
const restoring = ref(false)
let disposed = false
const filtered = computed(() => items.value.filter(item => `${item.title} ${item.sessionId}`.toLowerCase().includes(search.value.trim().toLowerCase())))

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const history = await window.parallax.session.agentHistory()
    if (!disposed) items.value = history
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) loading.value = false
  }
}

async function restore(item: AgentSessionHistoryItem): Promise<void> {
  if (restoring.value) return
  restoring.value = true
  error.value = ''
  try {
    await window.parallax.session.restoreAgent(item.sessionId)
    if (!disposed) emit('close')
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) restoring.value = false
  }
}

function close(): void { emit('close') }
function keydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopImmediatePropagation()
  close()
}
function backdrop(event: MouseEvent): void {
  const element = dialog.value
  if (!element || event.target !== element) return
  const rect = element.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
}

onMounted(() => {
  dialog.value?.showModal()
  window.addEventListener('keydown', keydown, true)
  void refresh()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', keydown, true)
  dialog.value?.close()
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="session-history" aria-labelledby="session-history-title" @cancel.prevent="close" @click="backdrop">
      <header>
        <h2 id="session-history-title">会话历史</h2>
        <button type="button" class="close-button" aria-label="关闭会话历史" @click="close"><IconX :size="18" /></button>
      </header>
      <div class="history-toolbar">
        <div class="history-search">
          <IconSearch :size="16" :stroke-width="1.7" aria-hidden="true" />
          <input v-model="search" type="search" aria-label="搜索历史会话" placeholder="搜索会话标题或 ID" autofocus />
        </div>
        <button type="button" class="refresh-button" :disabled="loading || restoring" @click="refresh"><IconRefresh :size="16" :stroke-width="1.7" aria-hidden="true" />刷新</button>
      </div>
      <div v-if="!loading" class="history-count">{{ search.trim() ? `找到 ${filtered.length} 条会话` : `共 ${items.length} 条会话` }}</div>
      <p v-if="error" class="history-error" role="alert">{{ error }}</p>
      <div class="history-list" :aria-busy="loading || restoring">
        <p v-if="loading" role="status">正在加载…</p>
        <p v-else-if="!filtered.length">{{ items.length ? '没有匹配的会话。' : '暂无历史会话。' }}</p>
        <button v-for="item in filtered" v-else :key="item.sessionId" type="button" class="history-item" :disabled="restoring" @click="restore(item)">
          <span class="history-title-row"><span class="history-title">{{ item.title }}</span><span v-if="item.current" class="history-current">当前会话</span></span>
          <span class="history-meta"><time :datetime="item.startedAt">{{ new Date(item.startedAt).toLocaleString() }}</time><span>{{ item.messageCount }} 条消息</span></span>
          <span class="history-action">{{ restoring ? '正在打开…' : item.current ? '返回对话' : '继续对话' }}<IconArrowRight :size="14" :stroke-width="1.7" aria-hidden="true" /></span>
        </button>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.session-history { box-sizing: border-box; width: min(680px, calc(100vw - 48px)); height: 75vh; max-height: calc(100vh - 48px); padding: 0; overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--surface); color: var(--ink); box-shadow: var(--shadow-pop); font-family: var(--font-ui); font-size: var(--font-size-chat-list); }
.session-history[open] { display: flex; flex-direction: column; }
.session-history::backdrop { background: var(--dialog-overlay); }
header { display: flex; flex: none; align-items: center; justify-content: space-between; padding: 20px 24px 12px; }
h2 { margin: 0; color: var(--ink); font-size: var(--font-size-panel-title); font-weight: 600; }
button { border: 0; border-radius: var(--radius-control); outline: none; background: transparent; color: var(--ink2); font: inherit; cursor: pointer; }
.close-button { display: grid; flex: none; place-items: center; width: 32px; height: 32px; }
.history-toolbar { display: flex; flex: none; align-items: center; gap: 12px; padding: 4px 24px 16px; }
.history-search { display: flex; flex: 1; min-width: 0; align-items: center; gap: 8px; height: 36px; padding: 0 10px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--sunken); color: var(--ink2); }
.history-search > svg { flex: none; }
.history-search:focus-within { border-color: var(--ink3); background: var(--hover); }
input { min-width: 0; width: 100%; padding: 0; border: 0; outline: none; background: transparent; color: var(--ink); font: inherit; }
input::placeholder { color: var(--ink2); }
.refresh-button { display: flex; flex: none; align-items: center; gap: 6px; height: 36px; padding: 0 10px; }
.history-count { flex: none; padding: 0 24px 8px; color: var(--ink2); font-size: var(--font-size-task-meta); }
.history-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 12px 16px; }
.history-list > p { margin: 0; padding: 28px 12px; color: var(--ink2); text-align: center; }
.history-item { position: relative; display: flex; flex-direction: column; gap: 8px; width: 100%; padding: 16px 12px; text-align: left; }
.history-item + .history-item::before { position: absolute; top: 0; right: 12px; left: 12px; height: 1px; background: var(--line-soft); content: ''; }
.history-title-row { display: flex; align-items: flex-start; gap: 12px; width: 100%; }
.history-title { display: -webkit-box; flex: 1; min-width: 0; overflow: hidden; color: var(--ink); font-size: var(--font-size-panel-body); font-weight: 500; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.history-current { flex: none; padding: 2px 6px; border-radius: var(--radius-control); background: var(--sunken); color: var(--ink2); font-size: var(--font-size-task-meta); white-space: nowrap; }
.history-meta { display: flex; flex-wrap: wrap; gap: 12px; color: var(--ink2); font-size: var(--font-size-task-meta); font-variant-numeric: tabular-nums; }
.history-action { display: flex; align-items: center; gap: 6px; color: var(--ink2); font-size: var(--font-size-task-meta); }
.history-error { flex: none; margin: 0; padding: 0 24px 12px; color: var(--danger); }
button:enabled:hover, button:focus-visible { background: var(--hover); color: var(--ink); }
.history-item:hover .history-action, .history-item:focus-visible .history-action { color: var(--ink); }
button:disabled { opacity: 0.5; cursor: default; }
.session-history:focus-visible, button:focus-visible, input:focus-visible { outline: none; box-shadow: none; }
</style>
