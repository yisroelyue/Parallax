<script setup lang="ts">
/**
 * 单条消息（布局与示例对话一致：头像 + 元信息行 + 正文）。
 * - 应用通知（internalEvent）：低饱和通知条；
 * - 用户消息：右对齐，元信息行（发言者标签 + 时间）+ 气泡，纯文本不渲染 Markdown；
 * - Agent 回复：助手标签 + 状态点（进行中白呼吸/失败红/完成绿）→ 按轮次展示正文和工具步骤；
 * - 空内容（切泡残留）不渲染；但流式草稿即便还没出字也渲染元信息行，
 *   保证点击发送后立刻看到「进行中」状态。
 * 样式类 .msg-* 为共享样式（同目录 message-stream.css，本组件 scoped 引入）。
 */
import { computed, ref } from 'vue'
import { IconBell, IconChevronRight } from '@tabler/icons-vue'
import type { ChatMessage } from '@shared/chat'
import type { BotCard } from '@shared/bot-protocol'
import MarkdownView from '../../../components/MarkdownView.vue'
import ToolSteps from './ToolSteps.vue'
import MessageAttachments from './MessageAttachments.vue'
import TodoCard from './TodoCard.vue'
import BotResultCard from './BotResultCard.vue'
import { parseBotResult } from '../bot-result'
import AgentAvatar from './AgentAvatar.vue'
import userAvatar from '@assets/svg/用户.svg'
import { userProfile } from '../user-profile'

const props = withDefaults(defineProps<{
  message: ChatMessage
  /** 当前实体会话 key：附件路径与文件打开按实体解析 */
  entityKey?: string
  /** 当前会话是 Bot 时传入该 Bot（显示它自己的头像、名称与标签） */
  bot?: BotCard
  /** 仅流式草稿为 true（思考三点、状态点白色呼吸） */
  streaming?: boolean
  /** 上一轮流式失败/取消收尾（状态点红色） */
  failed?: boolean
  steps?: ChatMessage[]
  cancelled?: boolean
}>(), { entityKey: 'agent' })

const emit = defineEmits<{ botInfo: [bot: BotCard]; openBot: [botId: string] }>()
const botResult = computed(() => parseBotResult(props.message))
const steps = computed(() => props.steps ?? [props.message])
const expanded = ref(false)
const finalStep = computed(() => steps.value.at(-1)!)
const collapsible = computed(() => steps.value.length > 1 && !props.streaming && !props.failed &&
  !props.cancelled && !finalStep.value.toolEvents.length && !!finalStep.value.text.trim())
const toolCount = computed(() => steps.value.reduce((sum, step) => sum + step.toolEvents.length, 0))
/** 展示去掉开头的【xxx】包装：全角方括号自带左侧留白，会让首行看起来缩进。 */
function stripNoticeLabel(text: string): string {
  const match = /^【([^】]+)】\s*/.exec(text)
  if (!match) return text
  const rest = text.slice(match[0].length)
  return rest ? `${match[1]} · ${rest}` : match[1]
}

/** 应用通知正文按空行分段，段间距交给样式控制，不再由空行撑开。 */
const noticeParagraphs = computed(() =>
  props.message.text.split(/\n{2,}/)
    .map(line => stripNoticeLabel(line.trim()))
    .filter(Boolean))

/** 元信息行的时间：只有带时间戳的消息才显示（旧数据可能没有） */
const timeText = computed(() => {
  if (!props.message.at) return ''
  const date = new Date(props.message.at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
})
</script>

<template>
  <!-- 委托结果独立展示 Bot 身份；其余应用内部事件继续使用通知条。 -->
  <BotResultCard v-if="botResult" :message="message" :result="botResult" :bot="bot" @bot-info="emit('botInfo', $event)" @open-bot="emit('openBot', $event)" />
  <div v-else-if="message.local && message.internalEvent && message.from === 'system'" class="msg-local-divider" role="note">
    <span>{{ message.text }}</span>
  </div>
  <div v-else-if="message.internalEvent" class="msg-notice" role="note">
    <div class="msg-notice-head">
      <span class="msg-notice-icon" aria-hidden="true"><IconBell :size="12" :stroke-width="1.8" /></span>
      <span class="msg-notice-tag">应用通知</span>
    </div>
    <div class="msg-notice-body">
      <p v-for="(paragraph, index) in noticeParagraphs" :key="index" class="msg-notice-text">{{ paragraph }}</p>
    </div>
  </div>
  <!-- 用户主动取消：中性状态行，不是失败提示 -->
  <div v-else-if="message.cancelled" class="msg-cancelled" role="status">{{ message.text }}</div>
  <div v-else-if="message.isUser" class="msg msg-user">
    <div class="msg-wrap">
      <div class="msg-meta">
        <b v-if="message.origin === 'agent'">Parallax</b>
        <b v-else>{{ userProfile.name || 'user' }}</b>
        <time v-if="timeText">{{ timeText }}</time>
      </div>
      <div class="msg-bubble" :class="{ queued: message.queued }">
        <span v-if="message.queued" class="queued-tag">排队中</span>
        <MessageAttachments v-if="message.attachments.length" :items="message.attachments" :entity-key="entityKey" />
        <span v-if="message.text" class="msg-bubble-text">{{ message.text }}</span>
      </div>
    </div>
    <span class="msg-avatar" :class="{ 'agent-avatar': message.origin === 'agent' }">
      <AgentAvatar v-if="message.origin === 'agent'"/>
      <img v-else class="user-avatar-photo" :src="userProfile.avatar || userAvatar" alt=""/>
    </span>
  </div>
  <div v-else-if="message.todoMode" class="todo-wrap">
    <TodoCard :mode="message.todoMode" />
  </div>
  <div v-else-if="message.text.trim() || message.toolEvents.length || streaming" class="msg">
    <button v-if="bot" class="msg-avatar bot-avatar msg-bot-button" type="button"
            :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"
            :aria-label="`查看 ${bot.name} 的详情`" @click="emit('botInfo', bot)">
      <img :src="bot.avatar" alt=""/>
    </button>
    <span v-else class="msg-avatar agent-avatar">
      <AgentAvatar/>
    </span>
    <div class="msg-wrap">
      <div class="msg-meta">
        <i class="dot" :class="streaming ? 'run' : failed ? 'fail' : 'done'" />
        <button v-if="bot" type="button" class="msg-bot-name"
                :aria-label="`查看 ${bot.name} 的详情`" @click="emit('botInfo', bot)">{{ bot.name }}</button>
        <b v-else>Parallax</b>
        <span class="msg-tag">{{ bot?.tag || '助手' }}</span>
        <time v-if="timeText">{{ timeText }}</time>
      </div>
      <button v-if="collapsible" type="button" class="process-toggle" :aria-expanded="expanded" @click="expanded = !expanded">
        <IconChevronRight :size="15" aria-hidden="true" />
        执行过程 · {{ toolCount }} 次工具调用
      </button>
      <template v-for="(step, index) in steps" :key="index">
        <div v-if="!collapsible || expanded || step === finalStep" class="reply-step">
          <MarkdownView v-if="step.text.trim()" :text="step.text" :streaming="streaming && step === finalStep && !step.toolEvents.length" />
          <ToolSteps v-if="step.toolEvents.length" :events="step.toolEvents" :entity-key="entityKey" />
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.process-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 0;
  border: none;
  background: transparent;
  color: var(--agent-muted);
  cursor: pointer;
}
.process-toggle:hover { color: var(--body); }
.process-toggle svg { transition: transform .2s ease; }
.process-toggle[aria-expanded="true"] svg { transform: rotate(90deg); }
.reply-step + .reply-step { margin-top: 10px; }

/* 对话列表使用独立字号，嵌套列表保持相同字号。 */
.msg :deep(.md-body ul),
.msg :deep(.md-body ol) {
  padding-left: 2.5em;
}

.msg :deep(.md-body li) {
  font-size: var(--font-size-chat-list);
}

/* 本地命令提示：文字居中，两侧用细线分隔。 */
.msg-local-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 24px 0;
  color: var(--test-ui-divider-ink);
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}
.msg-local-divider::before,
.msg-local-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--line);
}
.msg-local-divider span { flex: none; }

/* 应用通知卡片：图标与标签同行作头部，正文从卡片左内边距起全宽排列；大圆角、柔和描边与浮起阴影，左缩进对齐消息正文列。 */
.msg-notice {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 14px 0 14px 52px;
  padding: 10px 14px 12px;
  border: 1px solid var(--notice-line);
  border-radius: 14px;
  background: var(--notice-bg);
  box-shadow: var(--notice-shadow);
  color: var(--notice-ink);
  font-size: 13px;
  line-height: 1.65;
}
.msg-notice-head { display: flex; align-items: center; gap: 6px; }
.msg-notice-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--notice-accent-soft);
  color: var(--notice-accent);
}
.msg-notice-tag {
  color: var(--notice-tag-ink);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 1;
}
.msg-notice-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.msg-notice-text { margin: 0; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 720px) {
  .msg-notice { margin-left: 46px; }
}
/* 用户取消：居中弱化状态行，不带头像、不用错误色 */
.msg-cancelled {
  margin: 10px 0;
  color: var(--ink3);
  font-size: 12px;
  text-align: center;
}
.msg-bot-button { padding: 0; cursor: pointer; }
.msg-bot-button:focus-visible, .msg-bot-name:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.msg-bot-name { padding: 0; border: 0; background: transparent; color: var(--heading); font-size: 12px; font-weight: 600; cursor: pointer; }
.msg-bot-name:hover { text-decoration: underline; text-underline-offset: 2px; }
.todo-wrap { margin: 4px 0 20px; }
/* 排队等待续发的消息：半透明虚线框（->next task: 前缀文本） */
.msg-bubble.queued {
  border-style: dashed;
  opacity: 0.6;
}
.queued-tag {
  margin-right: 7px;
  padding: 1px 6px;
  border-radius: var(--radius-control);
  background: var(--tag-bg);
  color: var(--ink3);
  font-size: 10px;
}
/* 回合状态点：进行中橘色呼吸、完成绿（静态光晕 + 一次收尾扩散）、失败红 */
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ink3); }
.dot.done { background: var(--done); box-shadow: 0 0 0 4px var(--ok-soft); animation: dot-done 0.45s var(--ease-standard) 1; }
.dot.run { background: var(--run); animation: dot-breathe 1.1s ease-in-out infinite; }
.dot.fail { background: var(--term); }
@keyframes dot-breathe {
  50% { opacity: 0.35; }
}
/* 完成收尾：光晕从 0 扩到 7px 再落回静态的 4px，只播一次 */
@keyframes dot-done {
  from { box-shadow: 0 0 0 0 var(--ok-soft); }
  55% { box-shadow: 0 0 0 7px var(--ok-soft); }
  to { box-shadow: 0 0 0 4px var(--ok-soft); }
}
@media (prefers-reduced-motion: reduce) {
  /* 呼吸/起伏停止退化为静态；完成收尾也不再播放 */
  .dot.run, .dot.done { animation: none; }
}
</style>

<style scoped src="./message-stream.css"></style>
