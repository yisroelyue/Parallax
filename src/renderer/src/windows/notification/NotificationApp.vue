<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { IconArchive, IconHelpCircle, IconX } from '@tabler/icons-vue'
import type { DesktopNotification } from '@shared/notification'
import { toPlain } from '@shared/plain'
import QuestionResponder from '@renderer/components/QuestionResponder.vue'

const items = ref<DesktopNotification[]>([])
const list = ref<HTMLElement | null>(null)
const error = ref<Record<string, string>>({})
const sending = ref<string | null>(null)
let unsubscribe: (() => void) | undefined
let observer: ResizeObserver | undefined
let updateVersion = 0

function measure(): void {
  if (list.value) void window.parallax.notification.resize(list.value.offsetHeight + 16)
}

onMounted(async () => {
  const api = window.parallax.notification
  unsubscribe = api.onChanged(value => { updateVersion++; items.value = value; void nextTick(measure) })
  const initial = await api.visible()
  if (updateVersion === 0) items.value = initial
  await nextTick()
  if (list.value) {
    observer = new ResizeObserver(measure)
    observer.observe(list.value)
  }
  measure()
})
onBeforeUnmount(() => { unsubscribe?.(); observer?.disconnect() })

function dismiss(id: string): void {
  void window.parallax.notification.dismiss(id)
}

function open(id: string): void {
  void window.parallax.notification.open(id)
}

async function answer(item: DesktopNotification, answers: string[][]): Promise<void> {
  if (sending.value) return
  sending.value = item.id
  error.value[item.id] = ''
  try {
    await window.parallax.notification.answer(item.id, toPlain(answers))
  } catch (cause) {
    error.value[item.id] = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sending.value = null
  }
}

async function cancelQuestion(item: DesktopNotification): Promise<void> {
  try {
    await window.parallax.notification.cancelQuestion(item.id)
  } catch (cause) {
    error.value[item.id] = cause instanceof Error ? cause.message : String(cause)
  }
}
</script>

<template>
  <div class="notification-stack" aria-label="消息通知">
    <div ref="list" class="notification-list">
      <article v-for="item in items" :key="item.id" class="notification-card" :class="`is-${item.type}`">
        <template v-if="item.type === 'question' && item.questions?.length">
          <header class="notification-head">
            <button class="notification-heading" type="button" :aria-label="`打开${item.title}所在对话`" @click="open(item.id)">
              <IconHelpCircle :size="18" :stroke-width="1.8"/>
              <strong>{{ item.title }}</strong>
            </button>
            <button class="notification-close" type="button" :aria-label="`关闭${item.title}通知`" title="关闭通知" @click="dismiss(item.id)">
              <IconX :size="16" :stroke-width="1.8"/>
            </button>
          </header>
          <QuestionResponder :key="item.questionId" :questions="item.questions"
                             @answer="answer(item, $event)" @cancel="cancelQuestion(item)"/>
          <p v-if="error[item.id]" class="notification-error" role="alert">{{ error[item.id] }}</p>
        </template>
        <template v-else>
          <button class="notification-main" type="button" :aria-label="`查看${item.title}详情`" @click="open(item.id)">
            <span class="notification-icon"><IconArchive :size="20" :stroke-width="1.8"/></span>
            <span class="notification-copy">
              <strong>{{ item.title }}</strong>
              <span class="notification-body">{{ item.body }}</span>
            </span>
          </button>
          <button class="notification-close" type="button" :aria-label="`关闭${item.title}通知`" title="关闭通知" @click="dismiss(item.id)">
            <IconX :size="16" :stroke-width="1.8"/>
          </button>
        </template>
      </article>
    </div>
  </div>
</template>

<style scoped>
.notification-stack {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: 8px;
}
.notification-list { margin-top: auto; display: flex; flex-direction: column; gap: 8px; flex: none; }
.notification-card {
  min-height: 94px;
  display: flex;
  align-items: stretch;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  overflow: hidden;
}
.notification-card.is-question { display: block; }
.notification-main {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 15px 6px 12px 14px;
  text-align: left;
}
.notification-main:hover, .notification-heading:hover { background: var(--line-soft); }
.notification-icon, .notification-heading svg { flex: none; color: var(--info); }
.notification-copy { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.notification-copy strong, .notification-heading strong { color: var(--ink); font-size: var(--font-size-chat-list); line-height: 18px; }
.notification-body {
  color: var(--ink2);
  font-size: var(--font-size-task-meta);
  line-height: 17px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.notification-head { display: flex; align-items: center; justify-content: space-between; }
.notification-heading { min-width: 0; flex: 1; display: flex; align-items: center; gap: 8px; padding: 10px 14px; text-align: left; }
.notification-close { width: 34px; align-self: flex-start; display: grid; place-items: center; padding: 12px 8px; color: var(--ink2); }
.notification-close:hover { color: var(--ink); }
.is-question :deep(.question-card) { margin: 0; border: 0; border-radius: 0; box-shadow: none; background: transparent; }
.is-question :deep(.qc-head) { padding: 5px 14px; }
.is-question :deep(.qc-scroll) { max-height: 280px; }
.notification-error { margin: 4px 14px 10px; color: var(--danger); font-size: var(--font-size-task-tag); }
</style>
