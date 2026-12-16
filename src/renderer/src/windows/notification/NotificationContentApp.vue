<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { IconX } from '@tabler/icons-vue'
import type { DesktopNotification } from '@shared/notification'
import MarkdownView from '@renderer/components/MarkdownView.vue'

const item = ref<DesktopNotification | null>(null)
const error = ref('')

function close(): void {
  void window.parallax.window.close()
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target
  if (target instanceof Element && target.closest('.md-mermaid-preview-window')) return
  if (event.key === 'Escape' && !event.defaultPrevented) close()
}

onMounted(async () => {
  document.addEventListener('keydown', onKeydown)
  try {
    item.value = await window.parallax.notification.content()
    if (!item.value) error.value = '通知内容不可用'
  } catch {
    error.value = '通知内容加载失败，请关闭后重试'
  }
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <section class="content-window" aria-label="通知内容">
    <header class="content-header drag-region">
      <span>通知内容</span>
      <button class="content-close no-drag" type="button" aria-label="关闭通知内容" @click="close">
        <IconX :size="18" :stroke-width="1.8" />
      </button>
    </header>
    <main class="content-body">
      <template v-if="item">
        <h1>{{ item.title }}</h1>
        <time :datetime="new Date(item.createdAt).toISOString()">{{ new Date(item.createdAt).toLocaleString() }}</time>
        <MarkdownView :text="item.body" />
      </template>
      <p v-else role="status">{{ error || '正在加载通知内容…' }}</p>
    </main>
  </section>
</template>

<style scoped>
.content-window { height: 100%; display: flex; flex-direction: column; background: var(--surface); color: var(--body); }
.content-header { display: flex; flex: none; align-items: center; justify-content: space-between; padding: 10px 16px; border-bottom: 1px solid var(--line); color: var(--ink2); font-size: var(--font-size-panel-meta); }
.content-close { display: grid; place-items: center; width: 30px; height: 30px; border-radius: var(--radius-control); }
.content-close:hover { background: var(--hover); color: var(--ink); }
.content-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.content-body { flex: 1; min-height: 0; overflow: auto; padding: 24px 28px; overflow-wrap: anywhere; }
h1 { margin: 0 0 8px; color: var(--heading); font-size: var(--font-size-panel-title); line-height: 1.5; }
time { display: block; margin-bottom: 24px; color: var(--ink3); font-size: var(--font-size-panel-meta); }
</style>
