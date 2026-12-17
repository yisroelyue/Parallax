<script setup lang="ts">
/**
 * 消息卡单条消息：等待时显示动画，收到内容后只展示当前 Agent 回复。
 * 完整对话记录在对话卡由 MessageList 展示，这里不保存、不堆叠历史。
 */
import type { ChatMessage } from '@shared/chat'
import type { BotCard } from '@shared/bot-protocol'
import AgentAvatar from './AgentAvatar.vue'
import MessageBubble from './MessageBubble.vue'

defineProps<{
  message: ChatMessage | null
  entityKey: string
  bot?: BotCard
  waiting: boolean
  streaming: boolean
  failed: boolean
}>()

const emit = defineEmits<{ botInfo: [bot: BotCard] }>()
</script>

<template>
  <div class="compact-shell">
    <div class="compact-thread">
      <div v-if="waiting" class="compact-waiting" role="status" :aria-label="`等待 ${bot?.name ?? 'Agent'} 回复`">
        <span class="waiting-avatar msg-avatar" :class="bot ? 'bot-avatar' : 'agent-avatar'"
              :style="bot?.avatarBg ? { background: bot.avatarBg } : undefined" aria-hidden="true">
          <img v-if="bot" :src="bot.avatar" alt="" />
          <AgentAvatar v-else />
        </span>
        <span class="waiting-dots" aria-hidden="true"><i/><i/><i/></span>
      </div>
      <MessageBubble v-else-if="message" :message="message" :entity-key="entityKey"
                     :bot="bot" :streaming="streaming" :failed="failed" @bot-info="emit('botInfo', $event)" />
    </div>
  </div>
</template>

<style scoped>
.compact-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.compact-thread {
  flex: none;
  /* 随正文自然增高，上限沿用原消息区高度；矮屏为输入框与卡片间距留空间。 */
  max-height: var(--card-message-max, min(234px, max(48px, calc(55vh - 170px))));
  min-height: 0;
  overflow-y: auto;
}

/* 消息卡只保留头像与消息正文：隐藏 Parallax / tag / 状态点 / 时间行 */
.compact-thread :deep(.msg-meta) {
  display: none;
}

.compact-thread :deep(.msg) {
  margin: 0;
}

.compact-waiting {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}

.waiting-avatar {
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 0;
  background: transparent;
}

.waiting-dots {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 36px;
}

/* 等待态沿用 Bot 头像铺满容器的展示规则。 */
.waiting-avatar.bot-avatar { padding: 0; overflow: hidden; border-radius: var(--radius-avatar); }
.waiting-avatar.bot-avatar img { width: 100%; height: 100%; object-fit: cover; }

.waiting-dots i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink3);
  animation: compact-wait 1.2s ease-in-out infinite;
}

.waiting-dots i:nth-child(2) { animation-delay: .15s; }
.waiting-dots i:nth-child(3) { animation-delay: .3s; }

@keyframes compact-wait {
  0%, 60%, 100% { opacity: .4; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-4px); }
}

@media (prefers-reduced-motion: reduce) {
  .waiting-dots i { animation: none; opacity: 1; }
}

/* 消息滚动时，Agent 头像固定在消息区左上角。 */
.compact-thread :deep(.msg-avatar.agent-avatar),
.compact-thread :deep(.msg-avatar.bot-avatar) {
  position: sticky;
  top: 0;
  align-self: flex-start;
}

.compact-thread :deep(.msg-notice),
.compact-thread :deep(.msg-cancelled) {
  margin: 0;
}

</style>
