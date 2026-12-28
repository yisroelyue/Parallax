<script setup lang="ts">
/** 发送时将用户消息置顶一次并退出跟随；用户手动翻到最底部后恢复底部自动滚动。 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { IconArrowDown } from '@tabler/icons-vue'
import type { ChatMessage } from '@shared/chat'
import type { BotCard } from '@shared/bot-protocol'
import { parseEntityKey } from '@shared/session'
import { chat } from '../chat'
import MessageBubble from './MessageBubble.vue'
import { parseBotResult } from '../bot-result'
import { useSelectionAnalysis } from '../selection-analysis'

const emit = defineEmits<{ botInfo: [bot: BotCard] }>()
const props = defineProps<{ entityKey: string }>()
const view = computed(() => chat.conversation(props.entityKey))
const messages = computed(() => view.value.draft ? [...view.value.messages, view.value.draft] : view.value.messages)

/** 当前会话是 Bot 时，查找它的定义用于头像、名称与标签。 */
const activeBot = computed<BotCard | undefined>(() => {
  const entity = parseEntityKey(props.entityKey)
  if (entity?.kind !== 'bot') return undefined
  return chat.state.bots.find(bot => bot.id === entity.id)
})

/** 委托通知使用真实来源 Bot 的身份，Bot 直聊沿用当前实体。 */
function messageBot(message: ChatMessage): BotCard | undefined {
  if (message.internalEvent && message.from?.startsWith('bot:')) {
    return chat.state.bots.find(bot => `bot:${bot.id}` === message.from)
  }
  return activeBot.value
}

const transientBot = computed(() => {
  const entity = parseEntityKey(chat.transient.runningKey ?? chat.transient.entityKey)
  return entity?.kind === 'bot' ? chat.state.bots.find(bot => bot.id === entity.id) : undefined
})

const container = ref<HTMLElement | null>(null)
const openSelectionMenu = useSelectionAnalysis(() => props.entityKey)
const content = ref<HTMLElement | null>(null)
const showBackToBottom = ref(false)
let positionedRequest = 0
let contentObserver: ResizeObserver | null = null
let active = true
let savedScrollTop = 0
/** 是否跟随底部：发送置顶后关闭，用户翻到最底部或点击「回到底部」才重新开启。 */
let followBottom = true
/** 最近一次程序滚动的目标位置，用来区分程序滚动回响与用户手动滚动。 */
let programmaticTarget: number | null = null

interface DisplayGroup {
  speaker: 'user' | 'agent' | 'notice' | 'bot-result'
  items: ChatMessage[]
  key: string
  cancelled?: boolean
}

/** 仅连接同一回合内的工具步骤和后续答复。 */
const displayGroups = computed<DisplayGroup[]>(() => {
  const groups: DisplayGroup[] = []
  for (const [index, message] of messages.value.entries()) {
    const speaker = message.isUser ? 'user'
      : message.cancelled || message.internalEvent || message.local || message.todoMode
        ? (parseBotResult(message) ? 'bot-result' : 'notice') : 'agent'
    const last = groups.at(-1)
    const previous = last?.items.at(-1)
    if (message.cancelled && last) last.cancelled = true
    if (speaker === 'agent' && last?.speaker === 'agent' && previous?.toolEvents.length &&
        previous.from === message.from && previous.to === message.to &&
        (previous.turn === message.turn || message === view.value.draft)) {
      last.items.push(message)
    } else {
      groups.push({ speaker, items: [message], key: message.id ?? 'message-' + index })
    }
  }
  return groups
})

const latestGroup = computed(() => displayGroups.value.at(-1))

function isNearBottom(): boolean {
  const el = container.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 50
}

/** 程序滚动到目标位置，并记录实际落点供滚动事件识别。 */
function applyScroll(el: HTMLElement, top: number): void {
  el.scrollTop = top
  programmaticTarget = el.scrollTop
}

function scrollToBottom(): void {
  const el = container.value
  if (!el || !active) return
  applyScroll(el, el.scrollHeight)
  savedScrollTop = el.scrollTop
  showBackToBottom.value = false
}

/** 用户点击「回到底部」：贴底并重新开启底部跟随。 */
function jumpToBottom(): void {
  followBottom = true
  scrollToBottom()
}

function handleScroll(): void {
  if (!active) return
  const el = container.value
  if (!el) return
  savedScrollTop = el.scrollTop
  showBackToBottom.value = !isNearBottom()
  if (programmaticTarget !== null && Math.abs(el.scrollTop - programmaticTarget) <= 1) return
  programmaticTarget = null
  // 只有用户手动滚动才改变跟随：翻到最底部开始持续跟随，上翻立即停止。
  followBottom = isNearBottom()
}

/** 本轮不足一屏时补足留白，回复增长后自然占用这部分空间。 */
function updateSpace(): number {
  const body = content.value
  if (!body || !active) return 0
  const user = view.value.scrollToUserRequest
    ? body.querySelector<HTMLElement>('.message-card-user:not(:has(~ .message-card-user))')
    : null
  const top = user ? user.getBoundingClientRect().top - body.getBoundingClientRect().top : 0
  body.style.minHeight = top ? 'calc(100% + ' + top + 'px)' : ''
  const el = container.value
  // 用户已上翻但滚动事件还没派发时先退出跟随，避免把视图拉回底部。
  if (el && followBottom && programmaticTarget !== null && el.scrollTop < programmaticTarget - 1 && !isNearBottom()) {
    followBottom = false
  }
  if (followBottom) scrollToBottom()
  else showBackToBottom.value = !isNearBottom()
  return top
}

function positionMessages(): void {
  const el = container.value
  if (!active || !el) return
  const request = view.value.scrollToUserRequest
  if (request !== positionedRequest) {
    // 主动发送：只置顶最新用户消息一次并退出跟随，回复期间由用户决定是否跟到底部。
    positionedRequest = request
    followBottom = false
    applyScroll(el, updateSpace())
  } else {
    updateSpace()
    if (!followBottom) applyScroll(el, savedScrollTop)
  }
  handleScroll()
}

watch(() => view.value.scrollToUserRequest, positionMessages, { flush: 'post' })

function observeLayout(): void {
  if (content.value) contentObserver?.observe(content.value)
  if (container.value) contentObserver?.observe(container.value)
}

onMounted(() => {
  contentObserver = new ResizeObserver(updateSpace)
  observeLayout()
  if (view.value.scrollToUserRequest) positionMessages()
  else scrollToBottom()
})

onDeactivated(() => {
  active = false
  contentObserver?.disconnect()
  programmaticTarget = null
})

onActivated(async () => {
  active = true
  await nextTick()
  if (!active) return
  observeLayout()
  positionMessages()
})

onBeforeUnmount(() => contentObserver?.disconnect())
</script>

<template>
  <div class="message-list-wrap">
    <div ref="container" class="message-list" @scroll="handleScroll" @contextmenu="openSelectionMenu">
      <div ref="content" class="message-list-content">
        <div v-for="group in displayGroups" :key="group.key" class="message-card" :class="`message-card-${group.speaker}`">
          <MessageBubble
            :message="group.items[0]"
            :steps="group.items"
            :entity-key="entityKey"
            :bot="messageBot(group.items[0])"
            :streaming="view.streaming && group === latestGroup"
            :failed="view.failed && group === latestGroup"
            :cancelled="group.cancelled"
            @bot-info="emit('botInfo', $event)"
            @open-bot="chat.switchEntity({ kind: 'bot', id: $event })"
          />
        </div>
        <div v-if="chat.transient.message" class="message-card">
          <MessageBubble
            :message="chat.transient.message"
            :entity-key="chat.transient.entityKey"
            :bot="transientBot"
            :failed="chat.transient.failed"
            @bot-info="emit('botInfo', $event)"
          />
        </div>
        <p v-else-if="chat.transient.runningKey && !chat.transient.questionKey" class="message-card" role="status">
          {{ transientBot?.name ?? 'Bot' }}正在执行…
        </p>
      </div>
    </div>
    <Transition name="back-to-bottom">
      <button v-if="showBackToBottom" type="button" class="back-to-bottom" aria-label="回到底部" @click="jumpToBottom">
        <IconArrowDown :size="16" :stroke-width="1.8" aria-hidden="true" />
        <span>回到底部</span>
      </button>
    </Transition>
  </div>
</template>

<style scoped>
/* 高度交给父级 flex（.conversation-filled 的 flex:1 + min-height:0），
   这里不再写 height:100%，避免与底部输入区争抢高度 */
.message-list-wrap { position: relative; min-height: 0; }
.message-list { height: 100%; overflow-y: auto; overflow-anchor: none; }
/* 独立成块并建立 BFC，既保留消息卡片的上下外边距，又让 ResizeObserver 能观察内容高度变化 */
.message-list-content { display: flow-root; }
.message-card { margin: 14px 0; }
/* 应用通知条自带外边距，卡片不再叠加，避免上下空隙过大 */
.message-card-notice { margin: 0; }
.message-card :deep(.msg) { margin: 0; }
.message-card :deep(.msg + .msg) { margin-top: 10px; }
.back-to-bottom {
  position: absolute;
  left: 50%;
  bottom: 16px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--chat-jump-line);
  border-radius: var(--radius-pill);
  background: var(--chat-jump-bg);
  color: var(--chat-jump-ink);
  box-shadow: var(--shadow-pop);
  font-family: var(--font-ui);
  font-size: var(--font-size-panel-meta);
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transform: translateX(-50%);
  transition: background-color var(--duration-fast), color var(--duration-fast);
}
.back-to-bottom:hover {
  background: var(--chat-jump-hover);
}
.back-to-bottom:active { background: var(--chat-jump-line); }
.back-to-bottom:focus-visible {
  outline: 2px solid var(--chat-jump-bg);
  outline-offset: 3px;
}
.back-to-bottom-enter-active,
.back-to-bottom-leave-active {
  transition: opacity var(--duration-fast), transform var(--duration-fast) var(--ease-standard);
}
.back-to-bottom-enter-from,
.back-to-bottom-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}
.back-to-bottom-leave-active { pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .back-to-bottom,
  .back-to-bottom-enter-active,
  .back-to-bottom-leave-active { transition: none; }
}
</style>
