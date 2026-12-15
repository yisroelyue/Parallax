<script setup lang="ts">
/** 持久任务列表；点击后在唤出卡继续该任务的独立对话。 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { IconTrash } from '@tabler/icons-vue'
import type { BotCard } from '@shared/bot-protocol'
import type { BotTaskSummary } from '@shared/task-protocol'

const tasks = ref<BotTaskSummary[]>([])
const botsById = ref<Record<string, BotCard>>({})
const error = ref('')
const loading = ref(false)
const confirmingTaskId = ref<string | null>(null)
const deletingTaskId = ref<string | null>(null)
let revision = 0
let disposed = false

async function refresh(): Promise<void> {
  const current = ++revision
  loading.value = true
  try {
    const [items, bots] = await Promise.all([window.parallax.tasks.list(), window.parallax.bots.list()])
    if (disposed || current !== revision) return
    tasks.value = items
    botsById.value = Object.fromEntries(bots.map(bot => [bot.id, bot]))
    error.value = ''
  } catch (cause) {
    if (!disposed && current === revision) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (current === revision) loading.value = false
  }
}

async function open(task: BotTaskSummary): Promise<void> {
  try { await window.parallax.tasks.open(task.id) }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause) }
}

async function remove(taskId: string): Promise<void> {
  if (deletingTaskId.value) return
  deletingTaskId.value = taskId
  try {
    await window.parallax.tasks.delete(taskId)
    confirmingTaskId.value = null
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    deletingTaskId.value = null
  }
}

let stopEvents: (() => void) | undefined
onMounted(() => {
  void refresh()
  stopEvents = window.parallax.agent.onEvent(event => {
    if (event.type === 'task.changed') void refresh()
  })
})
onBeforeUnmount(() => { disposed = true; stopEvents?.() })
</script>

<template>
  <section class="task-page">
    <header class="task-head"><h1>任务</h1><button type="button" :disabled="loading" @click="refresh">刷新</button></header>
    <p v-if="error" class="task-error">{{ error }}</p>
    <p v-if="!loading && !tasks.length" class="task-empty">暂无任务。在输入框使用 @Bot 创建持续性任务。</p>
    <article v-for="task in tasks" :key="task.id" class="task-item">
      <button type="button" class="task-open" :aria-label="`打开 ${botsById[task.botId]?.name || task.botId} 的任务：${task.title}`" @click="open(task)">
        <span class="task-meta">
          <span class="task-bot">
            <img v-if="botsById[task.botId]" class="task-avatar" :src="botsById[task.botId].avatar" alt=""
                 :style="botsById[task.botId].avatarBg ? { background: botsById[task.botId].avatarBg } : undefined"/>
            <span v-else class="task-avatar task-avatar-fallback" aria-hidden="true">{{ task.botId.slice(0, 1).toUpperCase() }}</span>
            <span class="task-bot-name">{{ botsById[task.botId]?.name || task.botId }}</span>
            <span v-if="botsById[task.botId]?.tag" class="task-bot-tag">{{ botsById[task.botId].tag }}</span>
          </span>
          <time :datetime="new Date(task.createdAt).toISOString()">{{ new Date(task.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) }}</time>
        </span>
        <span class="task-body">{{ task.title }}</span>
      </button>
      <div class="task-footer">
        <span class="task-id">任务 ID：{{ task.id }}</span>
        <div class="task-delete-actions">
          <template v-if="confirmingTaskId === task.id">
            <button type="button" class="task-delete-confirm" :disabled="!!deletingTaskId" @click="remove(task.id)">{{ deletingTaskId === task.id ? '正在删除…' : '确认删除' }}</button>
            <button type="button" :disabled="!!deletingTaskId" @click="confirmingTaskId = null">取消</button>
          </template>
          <button v-else type="button" class="task-delete" :disabled="!!deletingTaskId"
                  :aria-label="`删除任务 ${task.id}`" title="删除任务" @click="confirmingTaskId = task.id">
            <IconTrash :size="16" :stroke-width="1.8" aria-hidden="true"/>
          </button>
        </div>
      </div>
    </article>
  </section>
</template>

<style scoped>
.task-page { flex: 1; min-height: 0; overflow-y: auto; padding: 18px; background: var(--sunken); }
.task-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
h1 { margin: 0; font-size: var(--font-size-task-title); color: var(--heading); }
.task-head button { padding: 5px 9px; border-radius: var(--radius-control); color: var(--ink2); }
.task-head button:hover { background: var(--hover); }
.task-item { margin-top: 12px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--raised); box-shadow: var(--shadow-card); transition: border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard), box-shadow var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard); }
.task-item:hover, .task-item:focus-within { border-color: var(--line); background: var(--hover); box-shadow: var(--shadow-task-hover); transform: translateY(-2px); }
.task-open { display: flex; flex-direction: column; align-items: stretch; justify-content: space-between; gap: 16px; box-sizing: border-box; width: 100%; min-height: 96px; padding: 18px 16px 10px; border-radius: inherit; text-align: left; cursor: pointer; }
.task-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.task-meta, .task-bot { display: flex; align-items: center; min-width: 0; }
.task-meta { justify-content: space-between; gap: 8px; }
.task-bot { gap: 6px; }
.task-avatar { flex: none; width: 22px; height: 22px; margin-right: 4px; border-radius: var(--radius-avatar); object-fit: cover; }
.task-avatar-fallback { display: grid; place-items: center; background: var(--agent-avatar-bg); color: var(--user-avatar-foreground); font-size: var(--font-size-task-meta); }
.task-bot-name { min-width: 0; overflow: hidden; color: var(--heading); font-size: var(--font-size-task-meta); font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.task-bot-tag { flex: none; color: var(--ink3); font-size: var(--font-size-task-tag); line-height: 1.2; white-space: nowrap; }
.task-bot-tag::before { content: '·'; margin-right: 6px; }
.task-meta time { flex: none; color: var(--ink3); font-size: var(--font-size-task-meta); font-variant-numeric: tabular-nums; white-space: nowrap; }
.task-body { color: var(--ink); font-size: var(--font-size-task-body); line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
.task-footer { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; padding: 0 16px 14px; }
.task-id { color: var(--ink3); font-size: var(--font-size-task-meta); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.task-delete-actions { display: flex; flex: none; align-items: center; gap: 4px; }
.task-delete-actions button { padding: 4px 6px; border-radius: var(--radius-control); color: var(--ink2); font-size: var(--font-size-task-meta); }
.task-delete-actions .task-delete { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; }
.task-delete-actions button:hover { background: var(--hover); }
.task-delete-actions button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.task-delete-actions .task-delete, .task-delete-actions .task-delete-confirm { color: var(--danger); }
.task-delete-actions button:disabled { cursor: default; opacity: 0.5; }
.task-empty { color: var(--ink3); font-size: var(--font-size-task-meta); }
.task-error { color: var(--danger); }
@media (prefers-reduced-motion: reduce) {
  .task-item { transition: none; }
  .task-item:hover, .task-item:focus-within { transform: none; }
}
</style>
