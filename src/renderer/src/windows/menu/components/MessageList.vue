<script setup lang="ts">
/** 发送时将用户消息置顶一次并退出跟随；用户手动翻到最底部后恢复底部自动滚动。 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { IconArrowDown } from '@tabler/icons-vue'
import type { ChatMessage, ToolEvent } from '@shared/chat'
import type { BotCard } from '@shared/bot-protocol'
import { parseEntityKey } from '@shared/session'
import { chat } from '../chat'
import MessageBubble from './MessageBubble.vue'
import SelectionAnalysis from './SelectionAnalysis.vue'
import { parseBotResult } from '../bot-result'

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

const container = ref<HTMLElement | null>(null)
const selectionAnalysis = ref<InstanceType<typeof SelectionAnalysis> | null>(null)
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
  /** 每条消息在 displayMessages 中的下标（用于判断流式/失败末条） */
  indices: number[]
  /** 整组助手消息的工具调用合并成一个概览区，与运行中草稿的展示保持一致。 */
  toolEvents: ToolEvent[]
  key: string
}

/**
 * 连续的 Parallax 消息共用一张卡片；用户消息与应用通知各自成组。
 * 整组只渲染一个工具概览区，工具调用按出现顺序合并，不再按落盘步骤拆成多个。
 */
const displayGroups = computed<DisplayGroup[]>(() => {
  const groups: DisplayGroup[] = []
  messages.value.forEach((message, index) => {
    // 用户取消是独立的状态行，不与上一条助手消息合并成气泡。
    if (message.cancelled) {
      groups.push({ speaker: 'notice', items: [message], indices: [index], toolEvents: [], key: `cancelled-${index}` })
      return
    }
    if (message.internalEvent) {
      groups.push({ speaker: parseBotResult(message) ? 'bot-result' : 'notice', items: [message], indices: [index], toolEvents: [], key: message.id ?? `notice-${index}` })
      return
    }
    const speaker = message.isUser ? 'user' : 'agent'
    const last = groups[groups.length - 1]
    if (speaker === 'agent' && last?.speaker === 'agent') {
      last.items.push(message)
      last.indices.push(index)
      last.toolEvents.push(...message.toolEvents)
    } else {
      groups.push({ speaker, items: [message], indices: [index], toolEvents: [...message.toolEvents], key: message.id ?? `message-${index}` })
    }
  })
  return groups
})

const lastIndex = computed(() => messages.value.length - 1)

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
    <div ref="container" class="message-list" @scroll="handleScroll" @contextmenu="selectionAnalysis?.openMenu($event)">
      <div ref="content" class="message-list-content">
        <div v-for="group in displayGroups" :key="group.key" class="message-card" :class="`message-card-${group.speaker}`">
          <MessageBubble
            v-for="(item, position) in group.items"
            :key="position"
            :message="item"
            :entity-key="entityKey"
            :bot="messageBot(item)"
            :tool-events="position === 0 ? group.toolEvents : []"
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
      <button v-if="showBackToBottom" type="button" class="back-to-bottom" aria-label="回到底部" @click="jumpToBottom">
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
.message-list { height: 100%; overflow-y: auto; overflow-anchor: none; }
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
