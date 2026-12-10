<script setup lang="ts">
/**
 * 空对话欢迎页：问候 + Bot 头像叠排。
 *
 * - 头像排按「右遮左 30%」叠压，点击头像即切换到该 Bot 的会话；
 *   悬停或聚焦时下方文案切换为该 Bot 的名字与职责。
 * - Bot 列表由宿主传入：用户 Bot 优先、展示全部可用 Bot、已剔除加载失败项。
 */
import parallaxIcon from '@assets/logo.svg'
import { ref } from 'vue'
import type { BotCard } from '@shared/bot-protocol'
import type { SessionEntity } from '@shared/session'

defineProps<{
  /** 欢迎页展示的全部可用 Bot（宿主已排序） */
  bots: BotCard[]
}>()

const emit = defineEmits<{
  /** 点击头像：切换到该 Bot 会话 */
  select: [entity: SessionEntity]
}>()

/** 悬停/聚焦中的 Bot：下方文案切换为其职责介绍 */
const hoverBot = ref<BotCard | null>(null)

/** 名字 · 标签 的展示文案 */
function botLabel(bot: BotCard): string {
  return `${bot.name} · ${bot.tag}`
}

/** 点击头像：切换到该 Bot 的会话。 */
function selectBot(id: string): void {
  emit('select', { kind: 'bot', id })
}

</script>

<template>
  <div class="conversation welcome" aria-label="欢迎">
    <h1><img class="eyebrow-logo parallax-logo" :src="parallaxIcon" alt=""/>有什么要做的？</h1>
    <div v-if="bots.length" class="welcome-bots" aria-label="Bot 入口">
      <div class="welcome-bot-images" aria-hidden="true">
        <img v-for="bot in bots" :key="bot.id" :src="bot.avatar" alt=""
             :class="{ 'welcome-bot-image-active': hoverBot?.id === bot.id }"
             :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"/>
      </div>
      <div class="welcome-bot-actions">
        <button
            v-for="bot in bots" :key="bot.id" type="button" class="welcome-bot"
            :title="`${bot.name} · ${bot.tag}`"
            :aria-label="`打开 ${bot.name} 会话（${bot.tag}）`"
            @click="selectBot(bot.id)"
            @mouseenter="hoverBot = bot" @mouseleave="hoverBot = null"
            @focus="hoverBot = bot" @blur="hoverBot = null"/>
      </div>
    </div>
    <p class="welcome-hint welcome-caption" aria-live="polite">
      <template v-if="hoverBot">
        <span class="welcome-caption-bot"><b>{{ botLabel(hoverBot) }}</b> — {{ hoverBot.description }}</span>
      </template>
      <template v-else>点击 Bot 进入与它的会话，也可直接和 Parallax 对话。</template>
    </p>
  </div>
</template>

<style scoped>
.welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  text-align: center;
}

/* 标题与提示样式自带：menu-conversation.css 挂在 MenuApp 上是 scoped，
   子组件模板元素（h1/img/p）匹配不到，须按 message-stream.css 先例在组件内实现 */
.welcome h1 {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin: 0;
  color: var(--heading);
  font-size: clamp(18px, 2.8vw, 28px);
  line-height: 1.18;
  letter-spacing: -1.2px;
  font-weight: 600;
  white-space: nowrap;
}

.eyebrow-logo {
  width: 34px;
  height: 34px;
  flex: none;
}

.welcome-hint {
  margin: 0;
  color: var(--ink3);
  font-size: 13px;
}

/* 头像叠排：直径 42px，右边遮住左边头像约 30%（13px）。 */
.welcome-bots {
  position: relative;
  justify-self: center;
  margin-top: 18px;
}

.welcome-bot-images {
  display: flex;
  pointer-events: none;
}

.welcome-bot-images img {
  position: relative;
  box-sizing: border-box;
  width: 42px;
  height: 42px;
  padding: 0;
  margin-left: -13px;
  border-radius: 50%;
  object-fit: cover;
  transition: transform 0.18s var(--ease-standard);
}

.welcome-bot-images img:first-child { margin-left: 0; }
.welcome-bot-images .welcome-bot-image-active { z-index: 1; transform: scale(1.14); }

.welcome-bot-actions {
  position: absolute;
  inset: 0;
  display: flex;
}

.welcome-bot {
  flex: 0 0 29px;
  height: 42px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.welcome-bot:last-child { flex-basis: 42px; }

.welcome-bot:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* 下方文案：默认为操作提示，悬停头像时切换为该 Bot 的职责。
   高度固定：两种内容行数不同，高度若随内容变会让整个欢迎块上下微跳。 */
.welcome-caption {
  display: flex;
  justify-content: center;
  max-width: 480px;
  height: 44px;
  margin: 14px 0 0;
  overflow: hidden;
}

.welcome-caption-bot {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  text-align: center;
}

.welcome-caption b { color: var(--ink); font-weight: 600; }
</style>
