<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { BotCard } from '@shared/bot-protocol'
import { toPlain } from '@shared/plain'
import { welcomeDocument, welcomeTokenNames } from '../../../services/bot-welcome'

const props = defineProps<{ bot: BotCard }>()
const emit = defineEmits<{ fill: [text: string]; send: [text: string] }>()
interface WelcomeFrame {
  id: number
  bot: BotCard
  source: string
  height: number
}
const frames = ref<WelcomeFrame[]>([])
const frameElements = new Map<number, HTMLIFrameElement>()
const visibleId = ref<number>()
const fallback = ref(false)
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
let observer: MutationObserver | undefined
let failed = false

function clearTimer(): void {
  if (timer) clearTimeout(timer)
  timer = undefined
}

function fail(error: unknown): void {
  if (failed) return
  failed = true
  frames.value = []
  visibleId.value = undefined
  fallback.value = true
  clearTimer()
  void window.parallax.writeRendererLog({
    level: 'WARN', scope: 'bot-welcome', message: 'Bot 欢迎页加载失败，已回退默认页',
    details: { botId: props.bot.id, error: String(error) },
  }).catch(() => {})
}

/** 只发送展示数据与主题变量，不把宿主 API 注入自定义页面。 */
function initialize(page: WelcomeFrame): void {
  const frame = frameElements.get(page.id)
  const style = getComputedStyle(frame ?? document.documentElement)
  const tokens: Record<string, string> = {}
  for (const key of welcomeTokenNames) tokens[key] = style.getPropertyValue(key)
  frame?.contentWindow?.postMessage({
    channel: 'parallax-welcome', type: 'init',
    value: { bot: toPlain(page.bot), tokens, theme: document.documentElement.dataset.theme ?? 'light' },
  }, '*')
}

function receive(event: MessageEvent): void {
  if (failed) return
  const page = frames.value.find(item => event.source === frameElements.get(item.id)?.contentWindow)
  if (!page) return
  const data = event.data
  if (!data || data.channel !== 'parallax-welcome') return
  if (data.type === 'loaded') initialize(page)
  else if (data.type === 'ready' && page.id === generation) {
    visibleId.value = page.id
    frames.value = [page]
    fallback.value = false
    clearTimer()
  }
  else if (data.type === 'error' && page.id === generation) fail(data.value)
  else if (data.type === 'height' && typeof data.value === 'number' && Number.isFinite(data.value)) {
    page.height = Math.max(80, Math.min(2000, Math.ceil(data.value)))
  } else if (page.id === visibleId.value && page.id === generation && (data.type === 'fill' || data.type === 'send') && typeof data.value === 'string') {
    const text = data.value.trim().slice(0, 20_000)
    if (text) emit(data.type, text)
  }
}

watch(() => props.bot, async bot => {
  const current = ++generation
  clearTimer()
  failed = false
  // 旧页保留到新页就绪，快速切换时只保留当前可见页与最后一次加载。
  frames.value = frames.value.filter(page => page.id === visibleId.value)
  try {
    const page = await window.parallax.bots.welcome(bot.id)
    if (current !== generation) return
    if (!page) {
      frames.value = []
      visibleId.value = undefined
      fallback.value = true
      return
    }
    frames.value.push({ id: current, bot, source: welcomeDocument(page), height: 240 })
    timer = setTimeout(() => fail('欢迎页初始化超时'), 8000)
  } catch (error) {
    if (current === generation) fail(error)
  }
}, { immediate: true })

onMounted(() => {
  window.addEventListener('message', receive)
  observer = new MutationObserver(() => frames.value.forEach(initialize))
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
})
onBeforeUnmount(() => {
  generation++
  clearTimer()
  observer?.disconnect()
  window.removeEventListener('message', receive)
})
</script>

<template>
  <div class="bot-welcome-host">
    <slot v-if="fallback" />
    <div v-for="page in frames" :key="page.id" class="bot-welcome-content"
         :class="{ 'is-loading': page.id !== visibleId, 'is-outgoing': page.id !== generation }"
         :inert="page.id !== visibleId || page.id !== generation">
      <iframe :ref="element => { if (element) frameElements.set(page.id, element as HTMLIFrameElement); else frameElements.delete(page.id) }"
              :srcdoc="page.source" sandbox="allow-scripts" title="Bot 欢迎页"
              :style="{ height: `${page.height}px` }" />
    </div>
  </div>
</template>

<style scoped>
/* 欢迎页仍是对话区的弹性主体，避免新增包装层把输入坞挤到顶部。 */
.bot-welcome-host { position: relative; display: flex; flex: 1 1 0; flex-direction: column; min-height: 0; overflow: auto; }
/* 短内容在可用对话区垂直居中，超出可用高度时从顶部正常滚动。 */
.bot-welcome-content { flex-shrink: 0; width: min(calc(100% - 64px), 1200px); margin: auto; padding: 16px 0; }
.bot-welcome-content.is-loading { position: absolute; left: 0; right: 0; visibility: hidden; pointer-events: none; }
.bot-welcome-content.is-outgoing { pointer-events: none; }
iframe { display: block; width: 100%; border: 0; background: var(--summon-card-bg); }

@media (max-width: 720px) {
  .bot-welcome-content { width: calc(100% - 32px); }
}
</style>
