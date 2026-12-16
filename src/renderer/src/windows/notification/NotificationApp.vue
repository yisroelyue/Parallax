<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { IconArchive, IconBell, IconChevronRight, IconHelpCircle, IconX } from '@tabler/icons-vue'
import type { DesktopNotification } from '@shared/notification'

const items = ref<DesktopNotification[]>([])
const list = ref<HTMLElement | null>(null)
const openError = ref('')
/** 相对时间基准；定时刷新，让「刚刚 / N 分钟前」保持准确。 */
const now = ref(Date.now())
let unsubscribe: (() => void) | undefined
let observer: ResizeObserver | undefined
let clock: ReturnType<typeof setInterval> | undefined
let updateVersion = 0

function measure(): void {
  if (list.value) void window.parallax.notification.resize(list.value.offsetHeight + 16)
}

function relativeTime(createdAt: number): string {
  const diff = Math.max(0, now.value - createdAt)
  const minute = 60_000
  if (diff < minute) return '刚刚'
  const minutes = Math.floor(diff / minute)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

onMounted(async () => {
  const api = window.parallax.notification
  unsubscribe = api.onChanged(value => {
    updateVersion++
    items.value = value
    now.value = Date.now()
    void nextTick(measure)
  })
  const initial = await api.visible()
  if (updateVersion === 0) items.value = initial
  now.value = Date.now()
  clock = setInterval(() => { now.value = Date.now() }, 30_000)
  await nextTick()
  if (list.value) {
    observer = new ResizeObserver(measure)
    observer.observe(list.value)
  }
  measure()
})
onBeforeUnmount(() => {
  unsubscribe?.()
  observer?.disconnect()
  if (clock) clearInterval(clock)
})

function dismiss(id: string): void {
  void window.parallax.notification.dismiss(id)
}

async function open(id: string): Promise<void> {
  openError.value = ''
  try {
    await window.parallax.notification.open(id)
  } catch {
    openError.value = '打开通知失败，请重试'
  }
}
</script>

<template>
  <div class="notification-stack" aria-label="消息通知">
    <div ref="list" class="notification-list">
      <p v-if="openError" class="notification-error" role="alert">{{ openError }}</p>
      <article v-for="item in items" :key="item.id" class="notification-card" :class="`is-${item.type}`">
        <button class="notification-main" type="button"
                :aria-label="item.type === 'question' ? `打开${item.title}所在对话` : `查看${item.title}详情`"
                @click="open(item.id)">
          <span class="notification-icon" aria-hidden="true">
            <IconHelpCircle v-if="item.type === 'question'" :size="20" :stroke-width="1.8"/>
            <IconBell v-else-if="item.type === 'message'" :size="20" :stroke-width="1.8"/>
            <IconArchive v-else :size="20" :stroke-width="1.8"/>
          </span>
          <span class="notification-copy">
            <strong class="notification-title">{{ item.title }}</strong>
            <template v-if="item.type === 'question' && item.questions?.length">
              <span v-for="(question, index) in item.questions" :key="index" class="notification-body"
                    :title="question.question">{{ question.question }}</span>
            </template>
            <span v-else class="notification-body" :title="item.body">{{ item.body }}</span>
          </span>
        </button>
        <button class="notification-close" type="button" :aria-label="`关闭${item.title}通知`" title="关闭通知"
                @click="dismiss(item.id)">
          <IconX :size="16" :stroke-width="1.8"/>
        </button>
        <footer class="notification-foot">
          <time class="notification-time" :datetime="new Date(item.createdAt).toISOString()">
            {{ relativeTime(item.createdAt) }}
          </time>
          <button class="notification-action" type="button" @click="open(item.id)">
            {{ item.type === 'question' ? '去回答' : item.type === 'message' ? (item.openMode === 'content' ? '查看内容' : '查看对话') : '打开' }}
            <IconChevronRight :size="14" :stroke-width="2" aria-hidden="true"/>
          </button>
        </footer>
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
.notification-error { margin: 0; padding: 8px 12px; border-radius: var(--radius-control); background: var(--notification-bg); color: var(--notification-body); font-size: var(--font-size-task-meta); }
.notification-card {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 13px 16px 0;
  border: 1px solid var(--notification-line);
  border-radius: var(--radius-tag);
  background: var(--notification-bg);
  box-shadow: var(--notification-shadow);
  transition: background var(--duration-fast);
}
.notification-card:hover { background: var(--notification-hover); }
.notification-main {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 20px 0 0;
  text-align: left;
  border-radius: var(--radius-control);
}
.notification-icon {
  flex: none;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-control);
  background: var(--notification-icon-bg);
  color: var(--notification-icon-ink);
}
.notification-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.notification-title {
  color: var(--notification-title);
  font-size: var(--font-size-composer-hint);
  font-weight: 600;
  line-height: 20px;
}
.notification-body {
  color: var(--notification-body);
  font-size: var(--font-size-task-meta);
  line-height: 17px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.notification-close {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-control);
  color: var(--notification-close);
  transition: background var(--duration-fast), color var(--duration-fast);
}
.notification-close:hover { color: var(--notification-title); background: var(--notification-close-hover-bg); }
.notification-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
  padding: 8px 0 10px;
  border-top: 1px solid var(--notification-divider);
}
.notification-time {
  color: var(--notification-muted);
  font-size: var(--font-size-task-meta);
  line-height: 17px;
}
.notification-action {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 0;
  border-radius: var(--radius-tag);
  color: var(--notification-accent);
  font-size: var(--font-size-task-meta);
  font-weight: 600;
  line-height: 17px;
  transition: opacity var(--duration-fast);
}
.notification-action:hover { opacity: 0.75; }
.notification-main:focus-visible,
.notification-close:focus-visible,
.notification-action:focus-visible {
  outline: 2px solid var(--notification-accent);
  outline-offset: 2px;
}
</style>
