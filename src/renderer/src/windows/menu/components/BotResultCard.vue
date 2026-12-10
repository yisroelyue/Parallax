<script setup lang="ts">
import { computed } from 'vue'
import { IconCheck, IconX, IconMinus } from '@tabler/icons-vue'
import type { BotCard } from '@shared/bot-protocol'
import type { ChatMessage } from '@shared/chat'
import { parseBotResult } from '../bot-result'
import { parseEntityKey } from '@shared/session'

const props = defineProps<{
  message: ChatMessage
  result: NonNullable<ReturnType<typeof parseBotResult>>
  bot?: BotCard
}>()
const emit = defineEmits<{ botInfo: [bot: BotCard]; openBot: [botId: string] }>()
/** 优先使用消息保存的来源，避免依赖 Bot 展示信息。 */
const botId = computed(() => {
  const source = parseEntityKey(props.message.from ?? '')
  return source?.kind === 'bot' ? source.id : props.bot?.id || props.message.botId
})
const name = computed(() => props.bot?.name || props.result.name)
const timeText = computed(() => props.message.at
  ? new Date(props.message.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  : '')
</script>

<template>
  <article class="msg msg-bot-result" :aria-label="`${name} 的委托结果`">
    <button v-if="bot" type="button" class="msg-avatar bot-avatar result-avatar"
            :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"
            :aria-label="`查看 ${name} 的详情`" @click="emit('botInfo', bot)">
      <img :src="bot.avatar" alt="" />
    </button>
    <span v-else class="msg-avatar" aria-hidden="true">{{ name.slice(0, 1) }}</span>
    <div class="msg-wrap">
      <div class="msg-meta result-meta">
        <button v-if="bot" type="button" class="result-name" @click="emit('botInfo', bot)">{{ name }}</button>
        <b v-else>{{ name }}</b>
        <span v-if="bot?.tag" class="msg-tag">{{ bot.tag }}</span>
        <time v-if="timeText">{{ timeText }}</time>
        <span class="result-status" :class="result.status">
          <IconCheck v-if="result.status === 'completed'" :size="14" aria-hidden="true" />
          <IconX v-else-if="result.status === 'failed'" :size="14" aria-hidden="true" />
          <IconMinus v-else :size="14" aria-hidden="true" />
          {{ result.status === 'completed' ? '已完成' : result.status === 'failed' ? '失败' : '已取消' }}
        </span>
      </div>
      <button type="button" class="result-card" :disabled="!botId"
              :aria-label="`打开 ${name} 的对话`" @click="botId && emit('openBot', botId)">
        <span class="result-summary">{{ result.summary }}</span>
      </button>
    </div>
  </article>
</template>

<style scoped src="./message-stream.css"></style>
<style scoped>
.result-avatar { padding: 0; border: 0; background: transparent; cursor: pointer; }
.result-avatar img { padding: 0; }
.result-meta { flex-wrap: wrap; margin-bottom: 8px; }
.result-name { padding: 0; border: 0; background: transparent; color: var(--heading); font-family: var(--font-ui); font-size: 12px; font-weight: 600; cursor: pointer; }
.result-name:hover { text-decoration: underline; text-underline-offset: 2px; }
.result-meta time { color: var(--agent-quiet); font: inherit; font-variant-numeric: tabular-nums; }
.result-status { display: inline-flex; align-items: center; gap: 4px; color: var(--ink3); }
.result-status.completed { color: var(--done); }
.result-status.failed { color: var(--term); }
.result-card { display: block; width: 100%; min-width: 0; padding: 11px 12px; border: 1px solid var(--agent-line); border-radius: var(--radius-control); background: var(--agent-surface); font-family: var(--font-ui); text-align: left; cursor: pointer; }
.result-card:hover:not(:disabled) { border-color: var(--line); background: var(--hover); }
.result-card:disabled { cursor: default; }
.result-summary { margin: 0; color: var(--body); font-size: 13px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.result-avatar:focus-visible, .result-name:focus-visible, .result-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
@media (max-width: 720px) {
  .result-meta .msg-tag { display: inline; }
}
</style>
