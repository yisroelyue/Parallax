<script setup lang="ts">
/** 当前主 Agent 任务的只读详情；会话与日志仍由主进程提供。 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { EntitySessionSnapshot, SessionLogEntry } from '@shared/session'

const snapshot = ref<EntitySessionSnapshot | null>(null)
const logs = ref<SessionLogEntry[]>([])
const loading = ref(false)
const error = ref('')
const latestRequest = computed(() => [...(snapshot.value?.messages ?? [])]
  .reverse().find((message) => message.role === 'user' && !message.internalEvent && message.origin !== 'agent'))
const statusLabel = computed(() => ({ idle: '空闲', running: '进行中', waiting_user: '等待回复' })[snapshot.value?.status ?? 'idle'])

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [current, recent] = await Promise.all([
      window.parallax.session.current('agent'),
      window.parallax.session.logs('agent', 50),
    ])
    snapshot.value = current
    logs.value = recent
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { void refresh(); timer = setInterval(() => { void refresh() }, 5000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section class="task-page">
    <header class="task-head"><h1>任务详情</h1><button type="button" @click="refresh">刷新</button></header>
    <p v-if="error" class="task-error">{{ error }}</p>
    <template v-else>
      <div class="task-status"><span>主 Agent</span><strong>{{ statusLabel }}</strong></div>
      <div class="task-request">
        <h2>当前请求</h2>
        <p>{{ latestRequest?.content || '还没有当前任务' }}</p>
      </div>
      <div class="task-history">
        <h2>最近活动 <span v-if="loading">更新中…</span></h2>
        <p v-if="!logs.length" class="task-empty">暂无活动记录</p>
        <ol v-else>
          <li v-for="entry in [...logs].reverse()" :key="entry.seq">
            <time>{{ new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false }) }}</time>
            <span>{{ entry.message }}</span>
          </li>
        </ol>
      </div>
    </template>
  </section>
</template>

<style scoped>
.task-page { flex: 1; min-height: 0; overflow-y: auto; padding: 18px; background: var(--sunken); }
.task-head { display: flex; align-items: center; justify-content: space-between; }
h1 { margin: 0; font-size: 20px; color: var(--heading); }
h2 { margin: 0 0 8px; font-size: 12px; font-weight: 600; color: var(--ink3); }
.task-head button { padding: 5px 9px; border-radius: var(--radius-control); color: var(--ink2); }
.task-head button:hover { background: var(--hover); }
.task-status, .task-request, .task-history { margin-top: 16px; padding: 14px; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--raised); }
.task-status { display: flex; justify-content: space-between; color: var(--ink2); }
.task-status strong { color: var(--ink); }
.task-request p { margin: 0; color: var(--ink); overflow-wrap: anywhere; white-space: pre-wrap; }
.task-history h2 span { margin-left: 8px; font-weight: 400; }
.task-history ol { margin: 0; padding: 0; list-style: none; }
.task-history li { display: flex; flex-direction: column; gap: 2px; padding: 9px 0; border-top: 1px solid var(--line-soft); overflow-wrap: anywhere; }
.task-history time, .task-empty { color: var(--ink3); font-size: 11px; }
.task-error { color: var(--danger); }
</style>
