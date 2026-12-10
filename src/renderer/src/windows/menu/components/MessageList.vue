<script setup lang="ts">
/**
 * 消息列表：距底 ≤50px 时自动跟随滚动，上翻出现「回到底部」浮钮。
 * 用户发送消息时强制回到底部；流式输出期间仅在用户仍停留底部附近时跟随，
 * 用户手动上滑查看历史后不再强行拉回。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { IconArrowDown } from '@tabler/icons-vue'
import type { ChatMessage } from '@shared/chat'
import type { BotCard } from '@shared/bot-protocol'
import { parseEntityKey } from '@shared/session'
import { chat } from '../chat'
import MessageBubble from './MessageBubble.vue'
import SelectionAnalysis from './SelectionAnalysis.vue'
import { parseBotResult } from '../bot-result'

const emit = defineEmits<{ botInfo: [bot: BotCard] }>()
const props = defineProps<{ entityKey: string; roundOnly?: boolean }>()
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

const container = ref<HTMLElement | null>(null)
const selectionAnalysis = ref<InstanceType<typeof SelectionAnalysis> | null>(null)
const content = ref<HTMLElement | null>(null)
const showBackToBottom = ref(false)
/** 是否跟随底部：用户上滑离开底部附近后置 false，回到底部或发送消息后恢复 */
const stickToBottom = ref(true)
let contentObserver: ResizeObserver | null = null
let active = true
let savedScrollTop = 0

interface DisplayGroup {
  speaker: 'user' | 'agent' | 'notice' | 'bot-result'
  items: ChatMessage[]
  /** 每条消息在 displayMessages 中的下标（用于判断流式/失败末条） */
  indices: number[]
  key: string
}

/**
 * 连续的 Parallax 消息共用一张卡片；用户消息与应用通知各自成组。
 * 每条助手消息独立渲染工具概览，不同轮次的工具调用不合并进同一容器。
 */
const allGroups = computed<DisplayGroup[]>(() => {
  const groups: DisplayGroup[] = []
  messages.value.forEach((message, index) => {
    // 用户取消是独立的状态行，不与上一条助手消息合并成气泡。
    if (message.cancelled) {
      groups.push({ speaker: 'notice', items: [message], indices: [index], key: `cancelled-${index}` })
      return
    }
    if (message.internalEvent) {
      groups.push({ speaker: parseBotResult(message) ? 'bot-result' : 'notice', items: [message], indices: [index], key: message.id ?? `notice-${index}` })
      return
    }
    const speaker = message.isUser ? 'user' : 'agent'
    const last = groups[groups.length - 1]
    if (speaker === 'agent' && last?.speaker === 'agent') {
      last.items.push(message)
      last.indices.push(index)
    } else {
      groups.push({ speaker, items: [message], indices: [index], key: message.id ?? `message-${index}` })
    }
  })
  return groups
})

/**
 * 紧凑态只展示最后一轮：从最后一条已发送的用户消息开始到末尾。
 * 排队消息（`queued: true`）属于下一轮，不能成为起点，否则会盖住正在流式的当前回复；
 * 它们仍留在切片末尾显示。没有任何已发送用户消息时，退回到最后一个排队/助手分组。
 */
const displayGroups = computed<DisplayGroup[]>(() => {
  if (!props.roundOnly) return allGroups.value
  const groups = allGroups.value
  let queuedFallback = -1
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index]
    if (group.speaker !== 'user') continue
    if (group.items.some((item) => !item.queued)) return groups.slice(index)
    if (queuedFallback < 0) queuedFallback = index
  }
  if (queuedFallback >= 0) return groups.slice(queuedFallback)
  return groups.slice(-1)
})

const lastIndex = computed(() => messages.value.length - 1)

function isNearBottom(): boolean {
  const el = container.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 50
}

function scrollToBottom(): void {
  const el = container.value
  if (!el || !active) return
  el.scrollTop = el.scrollHeight
  savedScrollTop = el.scrollTop
  stickToBottom.value = true
  showBackToBottom.value = false
}

function handleScroll(): void {
  if (!active) return
  savedScrollTop = container.value?.scrollTop ?? 0
  stickToBottom.value = isNearBottom()
  showBackToBottom.value = !stickToBottom.value
}

/** 用户主动发消息（含排队气泡）：无论当前是否在底部都强制回到底部。 */
watch(
  () => view.value.scrollToBottomRequest,
  async () => {
    if (!active) return
    await nextTick()
    scrollToBottom()
  },
)

watch(
  () => [
    messages.value.length,
    messages.value[messages.value.length - 1]?.text.length ?? 0,
    messages.value[messages.value.length - 1]?.toolEvents.length ?? 0,
  ],
  async () => {
    if (!active || !stickToBottom.value) return
    await nextTick()
    scrollToBottom()
  },
)

/** 扩展态离开时的滚动位置；再次展开时恢复。null 表示还没展开过，首次展开贴底。 */
let savedExpandedScrollTop: number | null = null

function afterTwoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}

/**
 * 紧凑态 / 扩展态切换：离开扩展态前保存滚动位置，再展开时恢复。
 * 窗口高度由主进程异步调整，所以恢复要等两帧，避免在旧高度下被钳到顶部。
 */
watch(
  () => props.roundOnly,
  async (now, previous) => {
    if (!active) return
    if (previous === false && container.value) {
      savedExpandedScrollTop = container.value.scrollTop
    }
    await nextTick()
    if (!active) return
    if (now) {
      scrollToBottom()
      return
    }
    await afterTwoFrames()
    if (!active || !container.value) return
    if (savedExpandedScrollTop === null) {
      scrollToBottom()
      return
    }
    container.value.scrollTop = savedExpandedScrollTop
    stickToBottom.value = isNearBottom()
    showBackToBottom.value = !stickToBottom.value
  },
)

onMounted(() => {
  scrollToBottom()
  // Markdown/图片/代码块异步撑高时继续贴底；用户上滑后 stickToBottom 为 false 不再跟随
  if (content.value) {
    contentObserver = new ResizeObserver(() => {
      if (stickToBottom.value) scrollToBottom()
    })
    contentObserver.observe(content.value)
  }
})

onDeactivated(() => {
  active = false
  contentObserver?.disconnect()
})

onActivated(async () => {
  active = true
  await nextTick()
  if (!active) return
  if (container.value) container.value.scrollTop = savedScrollTop
  if (stickToBottom.value) scrollToBottom()
  if (content.value) contentObserver?.observe(content.value)
})

onBeforeUnmount(() => contentObserver?.disconnect())
</script>

<template>
  <div class="message-list-wrap">
    <div ref="container" class="message-list" @scroll="handleScroll" @contextmenu="selectionAnalysis?.openMenu($event)">
      <div ref="content" class="message-list-content">
        <div v-for="group in displayGroups" :key="group.key" class="message-card" :class="`message-card-${group.speaker}`">
          <MessageBubble
            v-for="(item, position) in group.items"
            :key="position"
            :message="item"
            :entity-key="entityKey"
            :bot="messageBot(item)"
            :continuation="position > 0"
            :streaming="view.streaming && group.speaker === 'agent' && group.indices[position] === lastIndex"
            :failed="view.failed && group.speaker === 'agent' && group.indices[position] === lastIndex"
            @bot-info="emit('botInfo', $event)"
            @open-bot="chat.switchEntity({ kind: 'bot', id: $event })"
          />
        </div>
      </div>
    </div>
    <Transition name="back-to-bottom">
      <button v-if="showBackToBottom" type="button" class="back-to-bottom" aria-label="回到底部" @click="scrollToBottom">
        <IconArrowDown :size="16" :stroke-width="1.8" aria-hidden="true" />
        <span>回到底部</span>
      </button>
    </Transition>
    <SelectionAnalysis ref="selectionAnalysis" :entity-key="entityKey" />
  </div>
</template>

<style scoped>
/* 高度交给父级 flex（.conversation-filled 的 flex:1 + min-height:0），
   这里不再写 height:100%，避免与底部输入区争抢高度 */
.message-list-wrap { position: relative; min-height: 0; }
.message-list { height: 100%; overflow-y: auto; }
/* 独立成块并建立 BFC，既保留消息卡片的上下外边距，又让 ResizeObserver 能观察内容高度变化 */
.message-list-content { display: flow-root; }
.message-card { margin: 14px 0; }
/* 应用通知条自带外边距，卡片不再叠加，避免上下空隙过大 */
.message-card-notice { margin: 0; }
.message-card :deep(.msg) { margin: 0; }
.message-card :deep(.msg + .msg) { margin-top: 10px; }
.message-card-agent :deep(.msg-continuation) { margin-left: 52px; }
.back-to-bottom {
  position: absolute;
  left: 50%;
  bottom: 16px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--chat-jump-line);
  border-radius: var(--radius-pill);
  background: var(--chat-jump-bg);
  color: var(--chat-jump-ink);
  box-shadow: var(--shadow-pop);
  font-family: var(--font-ui);
  font-size: var(--font-size-chat-list);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transform: translateX(-50%);
  transition: background-color var(--duration-fast), color var(--duration-fast), transform var(--duration-fast) var(--ease-standard);
}
.back-to-bottom:hover {
  background: var(--chat-jump-hover);
  transform: translate(-50%, -2px);
}
.back-to-bottom:active { transform: translateX(-50%); }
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
