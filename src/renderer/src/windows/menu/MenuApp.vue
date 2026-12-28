<script setup lang="ts">
import '../../styles/panel-drawer.css'
import {serveConversation, connectConversation} from './conversation-bridge'
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component} from 'vue'
import type {
  AppSettings,
  PanelAppItem,
  PanelRecentItems,
  RuntimeStatus,
} from '@shared/types'
import {TODO_TYPE_DEFAULT} from '@shared/types'
import type {BotCard} from '@shared/bot-protocol'
import type {ChatMessage} from '@shared/chat'
import type {SessionEntity} from '@shared/session'
import {parseEntityKey} from '@shared/session'
import {toPlain} from '@shared/plain'
import {PERSONALITY_PRESETS, type AgentPersonality} from '@shared/agent-protocol'
import {ATTACHMENT_MAX_COUNT, ATTACHMENT_MIME_TYPES, defaultPromptFor, maxBytesForMime, mimeFromPath, type ClipboardAttachmentResult} from '@shared/attachments'
import {
  SUMMON_PADDING_X,
  SUMMON_PADDING_Y,
  type ConversationPosition,
  type SummonMetrics,
} from '@shared/summon'
import parallaxIcon from '@assets/logo.svg'
import sendUpActiveIcon from '@assets/svg/send_up_active.svg'
import artifactsRailIcon from '@assets/svg/制品仓库.svg'
import viewerAppIcon from '@assets/svg/markdown.svg'
import photoAppIcon from '@assets/svg/照片.svg'
import {
  IconArrowLeft as backToAgentIcon,
  IconCreditCard as contextIcon,
  IconMessageDots,
  IconHistory,
  IconPerspective,
  IconLayoutAlignCenter,
  IconLayoutAlignLeft,
  IconLayoutAlignRight,
  IconLayoutDistributeHorizontal,
  IconLayoutSidebar,
  IconEraser,
  IconMoodAnnoyed,
  IconInfoSquare,
  IconDots,
  IconMaximize as maximizeIcon,
  IconMinus as minimizeIcon,
  IconDeviceAnalytics as usageIcon,
  IconSettings as settingIcon,
  IconX as closeIcon,
  IconCalendarMonth as todoComposerIcon,
  IconSun as sunIcon,
  IconMoon as moonIcon,
  IconPalette as paletteIcon,
  IconFilter2 as memoryRailIcon,
  IconTag as todoRailIcon,
  IconKey as vaultRailIcon,
  IconArchive as artifactsPanelIcon,
} from '@tabler/icons-vue'
import {agentClient} from '../../services/agent-client'
import {createAttachmentStore} from '../../services/attachments'
import {todoStore} from '../../services/todos'
import {showToast} from '../../services/toast'
import ToastViewport from '../../components/ToastViewport.vue'
import {chat} from './chat'
import {matchBotMention, splitMentionSegments} from './composer-mention'
import {isHistoryBoundary} from './composer-history'
import {COMMANDS, findExactCommand, matchPrepareCommand} from './commands'
import {TEST_UI_MESSAGE} from './test-ui-message'
import {createPanel} from './panel'
import {applyUserProfile} from './user-profile'
import MessageList from './components/MessageList.vue'
import SessionHistoryDialog from './components/SessionHistoryDialog.vue'
import CompactMessage from './components/CompactMessage.vue'
import CardWelcome from './components/CardWelcome.vue'
import HelpCard from './components/HelpCard.vue'
import WelcomeHero from './components/WelcomeHero.vue'
import BotWelcome from './components/BotWelcome.vue'
import QuestionCard from './components/QuestionCard.vue'
import ModelPicker from './components/ModelPicker.vue'
import Palette from './components/Palette.vue'
import AttachmentStrip from './components/AttachmentStrip.vue'
import ImageViewer from '../../components/ImageViewer.vue'
import ContextViewer from './components/ContextViewer.vue'
import TodoPage from './pages/TodoPage.vue'
import MemoryPage from './pages/MemoryPage.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import UsageDialog from './components/UsageDialog.vue'
import ColorPaletteDialog from './components/ColorPaletteDialog.vue'
import ArtifactPanel from './components/drawers/ArtifactPanel.vue'
import VaultPanel from './components/drawers/VaultPanel.vue'
import ContactPanel from './components/right-panels/ContactPanel.vue'
import BotInfoDialog from './components/BotInfoDialog.vue'
import type {PendingAttachment} from '../../services/attachments'

const runtime = ref<RuntimeStatus>({state: 'starting', pid: null})
const sessionHistoryOpen = ref(false)
const frameGlowColors = ['violet', 'coral', 'cyan', 'amber', 'blue'] as const
type FrameGlowColor = (typeof frameGlowColors)[number]
const frameGlow = ref<FrameGlowColor>('violet')
let frameGlowTimer: ReturnType<typeof setInterval> | undefined
const themeDark = ref(document.documentElement.dataset.theme === 'dark')
const themeSwitching = ref(false)
let themeObserver: MutationObserver | undefined

function changeFrameGlow(): void {
  const options = frameGlowColors.filter((color) => color !== frameGlow.value)
  frameGlow.value = options[Math.floor(Math.random() * options.length)]
}

async function toggleMenuTheme(): Promise<void> {
  if (themeSwitching.value) return
  themeSwitching.value = true
  try {
    const theme = await window.parallax.prefs.saveMenuTheme(!themeDark.value)
    document.documentElement.dataset.theme = theme
    themeDark.value = theme === 'dark'
  } catch (error) {
    showToast(`切换主题失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  } finally {
    themeSwitching.value = false
  }
}
const settings = ref<AppSettings | null>(null)
const message = computed({
  get: () => chat.state.composerText,
  set: (text: string) => { chat.state.composerText = text },
})
const attachmentDrafts = new WeakMap<object, { epoch: number; store: ReturnType<typeof createAttachmentStore> }>()
const attachmentStore = computed(() => {
  const view = chat.conversation(chat.state.activeEntityKey)
  let draft = attachmentDrafts.get(view)
  if (!draft || draft.epoch !== view.epoch) {
    draft = { epoch: view.epoch, store: createAttachmentStore() }
    attachmentDrafts.set(view, draft)
  }
  return draft.store
})
const composerComposing = ref(false)
const usageOpen = ref(false)
const colorPaletteOpen = ref(false)
const isMaximized = ref(false)
const settingsOpen = ref(false)
type DrawerId = 'todos' | 'artifacts' | 'memory' | 'vault'
const activeDrawer = ref<DrawerId | null>(null)
/** Bot 清单直接跟随会话 store，初始化及刷新后提示栏同步更新。 */
const bots = computed(() => chat.state.bots)
const contactOrder = ref<string[]>([])
const contactOrderReady = ref(false)
const contactOrderSaving = ref(false)

/** 只调整联系人视图，不改变 Bot 定义、欢迎页顺序或当前会话。 */
async function saveContactOrder(order: string[]): Promise<void> {
  if (!contactOrderReady.value || contactOrderSaving.value) return
  const previous = contactOrder.value
  contactOrder.value = order
  contactOrderSaving.value = true
  try {
    const saved = await window.parallax.prefs.saveContactOrder(toPlain(order))
    contactOrder.value = saved.contacts.order
  } catch {
    contactOrder.value = previous
    showToast('顺序保存失败，请重试', 'error')
  } finally {
    contactOrderSaving.value = false
  }
}
const infoBot = ref<BotCard | null>(null)

/** 详情弹窗的“使用 Bot”沿用联系人切换会话。 */
function useInfoBot(bot: BotCard): void {
  handleContactSelect({kind: 'bot', id: bot.id})
}

/** 删除后同步联系人和消息列表中的 Bot 定义。 */
async function refreshBotsAfterDelete(): Promise<void> {
  const deletedId = infoBot.value?.id
  await chat.refreshContacts()
  if (deletedId && chat.activeEntity.kind === 'bot' && chat.activeEntity.id === deletedId) {
    await chat.switchEntity({kind: 'agent'})
  }
}

/** 待办输入目标：与主输入框共用，按钮或 /todo 打开。 */
const todoQuickOpen = ref(false)
const todoSubmitting = ref(false)
const panelApps = ref<PanelAppItem[]>([])
const panelRecent = ref<PanelRecentItems>({apps: [], bots: []})
const drawerItems = [
  {id: 'todos', label: '待办', icon: todoRailIcon},
  {id: 'artifacts', label: '成品', icon: artifactsRailIcon},
  {id: 'memory', label: '记忆', icon: memoryRailIcon},
  {id: 'vault', label: '密码本', icon: vaultRailIcon},
] as const
const modelPickerOpen = ref(false)
type CardMenu = 'personality' | 'position'
const cardMenu = ref<CardMenu | null>(null)
const cardMenuPanel = ref<HTMLElement | null>(null)
let cardMenuTrigger: HTMLElement | null = null
const CONVERSATION_POSITIONS: Record<ConversationPosition, {label: string; icon: Component}> = {
  left: {label: '屏幕左侧', icon: IconLayoutAlignLeft},
  right: {label: '屏幕右侧', icon: IconLayoutAlignRight},
  center: {label: '屏幕中央', icon: IconLayoutAlignCenter},
}
const personality = ref<AgentPersonality>('humor')
const PERSONALITY_LABELS: Record<AgentPersonality, string> = {
  humor: '幽默',
  serious: '严谨',
  concise: '简洁',
}
const modelPickerRef = ref<InstanceType<typeof ModelPicker> | null>(null)
const composerInput = ref<HTMLTextAreaElement | null>(null)
const modelChipWrap = ref<HTMLElement | null>(null)

// —— 消息卡展示当前 Agent 回复，对话卡展示完整对话 ——
/** 当前 MenuApp 只承载卡片；将来恢复完整窗口时改为 false 即可重新挂载左右栏。 */
const cardMode = true
const props = defineProps<{ conversationWindow?: boolean }>()
const cardExpanded = computed(() => Boolean(props.conversationWindow))
const conversationVisible = ref(false)
const sidePanelVisible = ref(false)
const helpOpen = ref(false)
const messageCardReopened = ref(false)
/** 状态栏输入卡「更多」横向菜单。 */
const compactMenuOpen = ref(false)
const compactMenuPanel = ref<HTMLElement | null>(null)
const compactMenuTrigger = ref<HTMLElement | null>(null)

/** 帮助借用展开窗口的可用高度，关闭后恢复原来的卡片模式。 */
async function setHelpOpen(open: boolean): Promise<void> {
  if (helpOpen.value === open) return
  helpOpen.value = open
  if (open) {
    commandPanel.dismiss(message.value)
    closeCardMenu()
    closeCompactMenu()
    modelPickerOpen.value = false
  }
  await nextTick()
  if (!cardExpanded.value) await window.parallax?.summon.setHelp(open)
  if (!open) scheduleCardResize()
  composerInput.value?.focus()
}

/** 帮助页点击命令只补入输入框，由用户确认后执行。 */
function prepareHelpCommand(name: string): void {
  if (name === 'help') return
  fillComposer(`/${name} `)
  commandPanel.dismiss(message.value)
}

function prepareHelpBot(name: string): void {
  fillComposer(`@${name}  `)
  commandPanel.dismiss(message.value)
}

const compactMenuOffset = ref(0)
/** 输入卡上方为菜单常驻预留透明区，菜单绝对定位显示，不触发窗口改尺寸。 */
const MOUSE_CAPTURE_SELECTOR = '.card-message-surface, .composer-dock, .compact-composer-toolbar, .compact-more-menu, .composer-palette, .composer-question, .card-help-surface'
/** null 表示未知（窗口刚显现），下一次移动必同步一次主进程状态。 */
let mousePassthroughActive: boolean | null = false

function closeCompactMenu(): void {
  compactMenuOpen.value = false
}

/** 菜单左缘对齐「更多」按钮，切换窗口宽度或按钮排布后重新计算。 */
function updateCompactMenuOffset(): void {
  const trigger = compactMenuTrigger.value
  const area = composerDock.value
  if (!trigger || !area) return
  compactMenuOffset.value = Math.max(0, trigger.getBoundingClientRect().left - area.getBoundingClientRect().left)
}

/** 打开「更多」菜单时收起其他浮层，避免与命令提示、模型或卡片菜单重叠。 */
function toggleCompactMenu(): void {
  if (compactMenuOpen.value) {
    closeCompactMenu()
    return
  }
  commandPanel.dismiss(message.value)
  closeCardMenu()
  if (helpOpen.value) void setHelpOpen(false)
  modelPickerOpen.value = false
  updateCompactMenuOffset()
  compactMenuOpen.value = true
}

/** 指针落在预留透明区时放开鼠标，让点击穿透到下层窗口；进入卡片或菜单后恢复捕获。 */
function handleSummonMouseMove(event: MouseEvent): void {
  if (cardExpanded.value) return
  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest(MOUSE_CAPTURE_SELECTOR)
  const ignore = !hit
  if (ignore === mousePassthroughActive) return
  mousePassthroughActive = ignore
  void window.parallax?.summon.setMousePassthrough(ignore)
}

async function openHelpFromCompactMenu(): Promise<void> {
  closeCompactMenu()
  await setHelpOpen(true)
}
/** 当前显示器下的消息卡尺寸上限，由主进程下发。 */
const cardMetrics = ref<SummonMetrics | null>(null)
/** 卡片布局容器，测量消息区、输入区与间距的总高度。 */
const cardFrame = ref<HTMLElement | null>(null)
/** 输入卡与独立提示框共同参与窗口高度测量。 */
const composerDock = ref<HTMLElement | null>(null)
const composerDockHeight = ref(38)
let compactInputWidth = 0
let cardResizeFrame = 0
let cardResizeObserver: ResizeObserver | null = null

/** 把主进程常量同步给 CSS，避免两边各写一份留白尺寸。 */
const cardStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    '--summon-padding-x': `${SUMMON_PADDING_X}px`,
    '--summon-padding-y': `${SUMMON_PADDING_Y}px`,
  }
  if (cardMetrics.value) {
    style['--summon-composer-width'] = `${cardMetrics.value.composerCardWidth}px`
    style['--summon-message-width'] = `${cardMetrics.value.messageCardWidth}px`
    style['--summon-conversation-width'] = `${cardMetrics.value.conversationCardWidth}px`
    style['--card-compact-max'] = `${cardMetrics.value.compactMaxCardHeight}px`
    // 消息正文之外还需容纳输入卡、12px 间距及消息卡的边框与内边距。
    style['--card-message-max'] = `${Math.max(0, Math.min(234, cardMetrics.value.compactMaxCardHeight - composerDockHeight.value - 42))}px`
  }
  return style
})

/** 上报消息卡高度，保持常驻输入卡底部居中。 */
function scheduleCardResize(): void {
  if (cardExpanded.value || cardResizeFrame) return
  cardResizeFrame = requestAnimationFrame(() => {
    cardResizeFrame = 0
    if (!cardFrame.value) return
    const input = composerInput.value
    if (input && input.offsetWidth !== compactInputWidth) {
      compactInputWidth = input.offsetWidth
      resizeComposer()
    }
    const height = cardFrame.value.offsetHeight + SUMMON_PADDING_Y * 2
    void window.parallax?.summon.resize(height)
  })
}

function closeConversation(): void {
  void window.parallax.summon.hide()
}

function toggleConversation(): Promise<void> {
  return window.parallax.summon.toggleConversation()
}

let pressClosesSidePanel = false

function handleSidePanelPress(): void {
  // 按住期间资料窗口可能因失焦自动收起，松开时仍执行按下时的关闭意图。
  pressClosesSidePanel = sidePanelVisible.value
}

function toggleSidePanel(event: MouseEvent): Promise<void> {
  if (event.detail > 0 && pressClosesSidePanel) return window.parallax.sidePanel.close()
  return window.parallax.sidePanel.toggle()
}

const recentReply = computed(() => {
  const view = chat.conversation(chat.state.activeEntityKey)
  const draft = view.draft
  if (draft && (draft.text.trim() || draft.toolEvents.length || draft.fileChanges.length)) return draft
  return view.messages.findLast(message => !message.isUser && !message.queued && !message.local) ?? null
})

/** 失焦隐藏态：窗口未聚焦期间保持消息卡收起，直到窗口重新聚焦或手动打开。 */
const messageCardBlurHidden = ref(false)
/** 失焦状态下按下消息卡按钮时，窗口会先因点击获得焦点并解除失焦隐藏，记录本次意图仍为「打开」。 */
let pressOpensMessageCard = false
function handleMessageCardPress(): void {
  pressOpensMessageCard = messageCardBlurHidden.value
}

async function openMessageCard(): Promise<void> {
  messageCardBlurHidden.value = false
  if (helpOpen.value) await setHelpOpen(false)
  dismissedMessage.value = null
  dismissedWaiting.value = false
  messageCardReopened.value = true
}

async function toggleMessageCard(): Promise<void> {
  if (pressOpensMessageCard) {
    pressOpensMessageCard = false
    await openMessageCard()
    return
  }
  if (!helpOpen.value && messageCardVisible.value) {
    dismissCurrentMessage()
    return
  }
  await openMessageCard()
}

/** 主进程据此判断可否直接在当前输入框回答，避免重复弹提问通知。 */
watch(
  () => chat.state.question?.entityKey ?? chat.state.activeEntityKey,
  (key) => { void window.parallax?.notification.setInputContext(key) },
  { immediate: true },
)

/**
 * 消息卡只展示当前回合的 Agent 回复；回复尚无内容时展示等待动画。
 * 用户消息和排队消息只在对话卡的完整记录里显示。
 */
const compactView = computed<{
  message: ChatMessage | null
  waiting: boolean
  streaming: boolean
  failed: boolean
}>(() => {
  if (chat.transient.message) return { message: chat.transient.message, waiting: false, streaming: false, failed: chat.transient.failed }
  const view = chat.conversation(chat.state.activeEntityKey)
  if (messageCardReopened.value && recentReply.value) {
    return { message: recentReply.value, waiting: false, streaming: recentReply.value === view.draft, failed: view.failed }
  }
  if (chat.transient.runningKey || chat.transient.questionKey) return { message: null, waiting: true, streaming: false, failed: false }
  const visible = view.messages.filter((message) => !message.queued)
  let start = -1
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    if (visible[index].isUser) {
      start = index
      break
    }
  }
  const round = start >= 0 ? visible.slice(start + 1) : visible
  const latest = view.draft ?? round.filter((message) => !message.isUser).at(-1) ?? null
  const waiting = chat.busy && (!latest || (!latest.text.trim() && !latest.toolEvents.length && !latest.fileChanges.length))
  if (!latest || latest.isUser || waiting) {
    return { message: null, waiting, streaming: false, failed: false }
  }
  return {
    message: latest,
    waiting: false,
    streaming: latest === view.draft,
    failed: view.failed,
  }
})

/** 一次性结果与等待中的调用按各自实体解析，避免沿用当前主会话头像。 */
const compactEntityKey = computed(() => chat.transient.message
    ? chat.transient.entityKey
    : messageCardReopened.value && recentReply.value
      ? chat.state.activeEntityKey
      : chat.transient.runningKey ?? chat.transient.questionKey ?? chat.state.activeEntityKey)
const compactBot = computed(() => {
  const from = compactView.value.message?.from
  if (from) return from.startsWith('bot:') ? bots.value.find(bot => `bot:${bot.id}` === from) : undefined
  const entity = parseEntityKey(compactEntityKey.value)
  return entity?.kind === 'bot' ? bots.value.find(bot => bot.id === entity.id) : undefined
})

/** 等待动画与新回复使用不同身份，切换时从消息顶部显示。 */
const compactKey = computed(() => {
  const message = compactView.value.message
  if (!message) return compactView.value.waiting ? 'waiting' : 'empty'
  if (message.id) return message.id
  return 'assistant-draft'
})

/** 隐藏窗口或消息卡失焦时清掉当前展示；会话记录保留，后续新回复正常显示。 */
const dismissedMessage = ref<ChatMessage | null>(null)
const dismissedWaiting = ref(false)
function dismissCurrentMessage(): void {
  // 先记录当前展示内容，再复原「手动打开」态：重开的消息卡收起时记的应是它自己，而不是普通视图。
  const message = compactView.value.message
  const waiting = compactView.value.waiting
  messageCardReopened.value = false
  dismissedMessage.value = message
  dismissedWaiting.value = waiting
  void nextTick(scheduleCardResize)
}
watch(() => compactView.value.waiting, (waiting) => {
  if (!waiting) dismissedWaiting.value = false
})
const messageCardVisible = computed(() => {
  if (messageCardBlurHidden.value) return false
  if (conversationVisible.value && !messageCardReopened.value && !chat.transient.message) return false
  const { message, waiting } = compactView.value
  if (waiting) return !dismissedWaiting.value
  if (!message) return messageCardReopened.value
  if (message === dismissedMessage.value) return false
  return !message.id || message.id !== dismissedMessage.value?.id
})

/** 右栏入口一次只打开一个抽屉。 */
function toggleDrawer(id: DrawerId): void {
  activeDrawer.value = activeDrawer.value === id ? null : id
}

function handleDrawerEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented && cardMenu.value) {
    event.preventDefault()
    closeCardMenu(true)
    return
  }
  if (event.key === 'Escape' && !event.defaultPrevented && compactMenuOpen.value) {
    event.preventDefault()
    closeCompactMenu()
    compactMenuTrigger.value?.focus()
    return
  }
  if (event.key === 'Escape' && helpOpen.value && !event.defaultPrevented) {
    event.preventDefault()
    void setHelpOpen(false)
    return
  }
  if (event.key === 'Escape' && activeDrawer.value) activeDrawer.value = null
}

/** 打开设置弹窗：完整窗口侧栏按钮使用；卡片模式下入口隐藏，本期不可达。 */
function openSettings(): void {
  settingsOpen.value = true
  modelPickerOpen.value = false
  // 弹窗期间主输入框让出焦点，避免键盘输入继续进输入框
  composerInput.value?.blur()
}

/* ---------------- 对话详情查看 ---------------- */

const conversationDetailOpen = ref(false)
watch(conversationVisible, open => {
  if (open) {
    messageCardReopened.value = false
    dismissedMessage.value = null
    dismissedWaiting.value = false
  } else if (!chat.busy && !chat.transient.message) dismissCurrentMessage()
})
const conversationDetailSupportsTrace = computed(() => {
  const entity = chat.activeEntity
  const bot = entity.kind === 'bot' ? chat.state.bots.find(item => item.id === entity.id) : undefined
  return bot?.supportsTrace ?? true
})
const conversationDetailRefreshKey = computed(() => {
  const view = chat.conversation(chat.state.activeEntityKey)
  return `${view.revision}:${view.draft?.text.length ?? 0}:${view.status}`
})

/** 打开会话详情：Agent 与 Bot 均默认上下文页签。 */
function openConversationDetail(): void {
  composerInput.value?.blur()
  conversationDetailOpen.value = true
}

/** / 命令与 @ Bot 共用提示面板，Bot 引用只补入正文。 */
const commandPanel = createPanel((trigger) => trigger === '/' ? COMMANDS : bots.value
  .filter(bot => bot.tag !== '加载失败')
  .map(bot => ({
    name: bot.name,
    tag: bot.tag,
    sortLast: bot.id === 'name-game',
    description: bot.description,
    keywords: [bot.id, bot.tag],
    icon: bot.avatar,
    iconBg: bot.avatarBg,
  })), ['/', '@'])

/** 输入框内的 Bot 引用片段：与发送解析同源，只识别文本开头的完整引用。 */
const mentionSegments = computed(() => splitMentionSegments(message.value, bots.value))
/** 高亮层显示条件：输入法组字期间交还原生显示，避免组合中的文字被整段透明。 */
const mentionHighlightVisible = computed(
    () => !composerComposing.value && mentionSegments.value.some((segment) => segment.mention),
)
/** 高亮层相对 textarea 的纵向滚动偏移，多行滚动时引用色块仍贴合原文。 */
const composerHighlightOffset = ref(0)

function handleComposerScroll(): void {
  composerHighlightOffset.value = composerInput.value?.scrollTop ?? 0
}

function resizeComposer(): void {
  const input = composerInput.value
  if (!input) return
  input.style.height = 'auto'
  const lineHeight = Number.parseFloat(getComputedStyle(input).lineHeight) || 24
  const maxHeight = lineHeight * 8
  input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`
  input.style.overflowY = input.scrollHeight > maxHeight ? 'auto' : 'hidden'
  // 出现竖向滚动条时把滚动条宽度交给高亮层，保证两层可用文本宽度与换行位置一致。
  input.parentElement?.style.setProperty('--composer-scrollbar', `${input.offsetWidth - input.clientWidth}px`)
  composerHighlightOffset.value = input.scrollTop
}

/** 输入或 Bot 清单变化时刷新提示；待办目标模式下不弹面板。 */
watch([message, bots], ([text]) => {
  void nextTick(resizeComposer)
  modelPickerOpen.value = false
  if (todoQuickOpen.value) {
    commandPanel.hide()
    return
  }
  commandPanel.updateQuery(text)
})

/** 输入历史（内存、全窗口共享，对齐 Flutter：不持久化、无上限、仅连续相同去重）。 */
const inputHistory: string[] = []
let historyIndex = -1
let historyDraft = ''

/** 切换或清空后重置历史浏览，避免向下回填上一个对话的临时草稿。 */
watch(() => [chat.state.activeEntityKey, chat.conversation(chat.state.activeEntityKey).epoch], () => {
  historyIndex = -1
  historyDraft = ''
  todoQuickOpen.value = false
  closeCardMenu()
  messageCardReopened.value = false
  commandPanel.hide()
  void nextTick(resizeComposer)
})

/** 历史回填后光标置尾（对齐 Flutter _setInputText）。 */
function setInputText(text: string): void {
  message.value = text
  void nextTick(() => {
    const el = composerInput.value
    if (el) el.selectionStart = el.selectionEnd = el.value.length
  })
}

function addInputHistory(text: string): void {
  const value = text.trim()
  if (!value) return
  if (inputHistory.length && inputHistory[inputHistory.length - 1] === value) {
    historyIndex = -1
    historyDraft = ''
    return
  }
  inputHistory.push(value)
  historyIndex = -1
  historyDraft = ''
}

/** ↑：首次浏览先存草稿；到最老一条封顶停留。 */
function showPreviousInput(): void {
  if (!inputHistory.length) return
  if (historyIndex === -1) historyDraft = message.value
  if (historyIndex < inputHistory.length - 1) historyIndex += 1
  setInputText(inputHistory[inputHistory.length - 1 - historyIndex])
}

/** ↓：越过最新一条时恢复草稿；不在浏览态无操作。 */
function showNextInput(): void {
  if (historyIndex === -1) return
  if (historyIndex > 0) {
    historyIndex -= 1
    setInputText(inputHistory[inputHistory.length - 1 - historyIndex])
  } else {
    historyIndex = -1
    setInputText(historyDraft)
    historyDraft = ''
  }
}

/** 时间问候：与 Flutter 五档一致（窗口打开时取当前小时） */
const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 5) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 13) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
})

const recentApps = computed(() => sortByRecent(panelApps.value, panelRecent.value.apps, (app) => app.id))
const panelAppIcons: Record<string, string> = {viewer: viewerAppIcon, photo: photoAppIcon}

/**
 * 单色 SVG 图标经 CSS mask 渲染（不要用 <img>）：图形的填充色交给 currentColor，
 * 这样左栏 hover / active 与深浅主题切换时图标颜色都能自动跟随。
 */
function railIconStyle(image: string): Record<string, string> {
  return {'--rail-icon': `url("${image}")`}
}

function sortByRecent<T>(items: T[], recent: string[], key: (item: T) => string): T[] {
  return [...items]
      .map((item, index) => ({item, index, rank: recent.indexOf(key(item))}))
      .sort((a, b) => {
        const aRank = a.rank < 0 ? recent.length + a.index : a.rank
        const bRank = b.rank < 0 ? recent.length + b.index : b.rank
        return aRank - bRank
      })
      .slice(0, 4)
      .map(({item}) => item)
}

async function recordPanelUse(kind: 'apps' | 'bots', id: string): Promise<void> {
  panelRecent.value = await window.parallax?.panel.recordRecent(kind, id) ?? panelRecent.value
}

async function launchPanelApp(item: PanelAppItem): Promise<void> {
  const launched = await window.parallax?.invoke(`${item.id}:launch`).catch(() => false)
  if (launched) await recordPanelUse('apps', item.id)
}

/**
 * 会话区：有消息、草稿或正在流式时显示消息列表，否则显示欢迎页。
 */
const chatMode = computed(
    () =>
        chat.displayMessages.length > 0 ||
        chat.state.draft !== null ||
        chat.busy,
)

/** 当前会话是 Bot 时取它的卡片，复制文本按 Bot 名称标注发言者。 */
const activeBotCard = computed(() => {
  const entity = chat.activeEntity
  if (entity.kind !== 'bot') return undefined
  return bots.value.find(bot => bot.id === entity.id)
})

/** 欢迎页头像排：用户 Bot 优先，展示全部可用 Bot；加载失败的 Bot 不进排。 */
const welcomeBots = computed(() => {
  const usable = bots.value.filter(bot => bot.tag !== '加载失败')
  return [
    ...usable.filter(bot => bot.source === 'user'),
    ...usable.filter(bot => bot.source === 'builtin'),
  ]
})

const activeProfile = computed(() => {
  const current = settings.value
  if (!current) return null
  return current.profiles.find((profile) => profile.id === current.activeProfileId) ?? current.profiles[0] ?? null
})
const profileLabel = computed(() => {
  const profile = activeProfile.value
  if (!profile) return '未配置模型'
  return profile.model ? `${profile.name} · ${profile.model}` : profile.name
})

function fillComposer(text: string): void {
  message.value = text
  composerInput.value?.focus()
}

/** 欢迎页快捷发送复用输入坞链路，保留附件、输入历史和命令处理。 */
function sendWelcomeMessage(text: string): void {
  if (chat.busy) return
  fillComposer(text)
  submitFromInput()
}

/* ---------------- 附件：粘贴 / 热键 / 查看 ---------------- */

const attachmentViewer = ref<{ src: string | null; fileName: string } | null>(null)

/** 手动把剪贴板文本插入光标处（Ctrl+V 被接管后原生粘贴不再触发）。 */
async function pasteTextIntoInput(): Promise<boolean> {
  const text = await window.parallax.attachments.readClipboardText().catch(() => '')
  if (!text) return false
  const el = composerInput.value
  if (!el) {
    message.value += text
    return true
  }
  const start = el.selectionStart ?? message.value.length
  const end = el.selectionEnd ?? message.value.length
  message.value = message.value.slice(0, start) + text + message.value.slice(end)
  void nextTick(() => {
    el.selectionStart = el.selectionEnd = start + text.length
  })
  return true
}

/** 读取到的附件加入附件条；忙时只提示不加入。 */
async function addClipboardAttachment(result: ClipboardAttachmentResult): Promise<void> {
  if (!result) return
  if (result.kind === 'files') {
    for (const item of result.items) await addClipboardAttachment(item)
    return
  }
  if (result.kind !== 'file' && result.kind !== 'bitmap') {
    await attachmentStore.value.add(result) // add 内部给出不支持/超限提示
    return
  }
  if (chat.busy) {
    attachmentStore.value.showHint('回复进行中，请稍后再添加附件')
    return
  }
  await attachmentStore.value.add(result)
  composerInput.value?.focus()
}

/**
 * Ctrl+V：先试剪贴板附件；没有附件时回退手动文本粘贴。
 * 与 Flutter 一致——不支持的类型优先回退文本，无文本才提示。
 */
async function pasteIntoInput(): Promise<void> {
  let result: ClipboardAttachmentResult = null
  try {
    result = await window.parallax.attachments.readClipboard()
    // 只打摘要：base64 可能有几 MB，整串打印会明显卡顿
    console.info('[Parallax] 剪贴板读取结果：', result?.kind ?? null, result
        ? {
          fileName: (result as { fileName?: string }).fileName,
          sizeBytes: (result as { sizeBytes?: number }).sizeBytes
        }
        : null)
  } catch (error) {
    attachmentStore.value.showHint(`读取剪贴板失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (result?.kind === 'file' || result?.kind === 'bitmap' || result?.kind === 'files') {
    await addClipboardAttachment(result)
    return
  }
  const pasted = await pasteTextIntoInput()
  if (!pasted && result) await attachmentStore.value.add(result)
}

/** 原生粘贴事件优先提取全部文件，兼容网页多图与右键粘贴；无文件时走系统剪贴板回退。 */
async function handleComposerPaste(event: ClipboardEvent): Promise<void> {
  event.preventDefault()
  const files = Array.from(event.clipboardData?.files ?? [])
  if (!files.length) { await pasteIntoInput(); return }
  // Chromium 对资源管理器多选有时只暴露一个 File，此时补读原生完整列表。
  if (files.length === 1) {
    const native = await window.parallax.attachments.readClipboard().catch(() => null)
    if (native?.kind === 'files') { await addClipboardAttachment(native); return }
  }
  for (const file of files.slice(0, ATTACHMENT_MAX_COUNT + 1)) {
    try {
      const mimeType = mimeFromPath(file.name) ?? (ATTACHMENT_MIME_TYPES.some(mime => mime === file.type) ? file.type : null)
      if (!mimeType) { await addClipboardAttachment({ kind: 'unsupported', fileName: file.name }); continue }
      if (file.size > maxBytesForMime(mimeType)) {
        await addClipboardAttachment({ kind: 'too-large', fileName: file.name, limitBytes: maxBytesForMime(mimeType) })
        continue
      }
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      await addClipboardAttachment({
        kind: 'file', fileName: file.name, mimeType,
        localPath: '', dataBase64, sizeBytes: file.size,
      })
    } catch (error) {
      attachmentStore.value.showHint(`读取粘贴文件失败：${String(error)}`)
    }
  }
}

/**
 * 待办目标模式下 Ctrl/Cmd+Enter：在光标处插入换行，不提交。
 * 优先 execCommand 以保留原生撤销栈；不可用时退回手工拼接并在下一帧定位光标到换行之后。
 * 两条路径都在下一帧重算自动高度。
 */
function insertComposerLineBreak(): void {
  const el = composerInput.value
  if (!el) {
    message.value += '\n'
    return
  }
  const before = el.value
  const start = el.selectionStart ?? before.length
  const end = el.selectionEnd ?? before.length
  let inserted = false
  try {
    inserted = document.execCommand('insertText', false, '\n')
  } catch {
    inserted = false
  }
  if (inserted && el.value !== before) {
    // execCommand 已改 DOM 并经 input 事件同步 v-model，光标与滚动由浏览器维持
    message.value = el.value
    void nextTick(resizeComposer)
    return
  }
  // 回退：手工拼接后下一帧写回 DOM，再定位光标到换行之后
  message.value = `${before.slice(0, start)}\n${before.slice(end)}`
  const caret = start + 1
  void nextTick(() => {
    resizeComposer()
    el.setSelectionRange(caret, caret)
  })
}

/** textarea keydown：待办模式 Ctrl+Enter 换行；粘贴统一由原生 paste 事件接管。 */
function handleComposerKeydown(event: KeyboardEvent): void {
  const withModifier = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
  // 仅待办目标模式接管：Enter（无修饰键）仍由 @keydown.enter.exact 保存待办
  if (todoQuickOpen.value && withModifier && (event.key === 'Enter' || event.key === 'NumpadEnter')) {
    event.preventDefault()
    insertComposerLineBreak()
  }
}

/** 附件预览：图片看大图，非图片用系统程序打开。 */
async function openAttachment(item: PendingAttachment): Promise<void> {
  if (!item.mimeType.startsWith('image/')) {
    await window.parallax.attachments.openFile(chat.state.activeEntityKey, item.localPath)
    return
  }
  attachmentViewer.value = {
    src: `data:${item.mimeType};base64,${item.dataBase64}`,
    fileName: item.fileName,
  }
}

/** 带附件发送：取走就绪附件；未就绪时不发（保留在附件条里）。 */
async function sendWithAttachments(text: string): Promise<void> {
  if (chat.busy) {
    attachmentStore.value.showHint('回复进行中，请等待当前回复完成再发送附件')
    return
  }
  const target = chat.state.activeEntityKey
  const ready = await attachmentStore.value.takeReady(() => target === chat.state.activeEntityKey)
  if (target !== chat.state.activeEntityKey) return
  if (!ready.length) {
    attachmentStore.value.showHint('附件尚未就绪，请稍候再发送')
    return
  }
  message.value = ''
  const prompt = text || defaultPromptFor(ready.map((item) => item.meta.mimeType))
  await chat.send(prompt, ready)
}

/** 切换为待办目标，内容沿用主输入框，目标条只显示一项。 */
function openTodoQuick(): void {
  todoQuickOpen.value = true
  commandPanel.hide()
  composerInput.value?.focus()
}

function closeTodoQuick(): void {
  todoQuickOpen.value = false
  composerInput.value?.focus()
}

function toggleTodoQuick(): void {
  if (todoQuickOpen.value) closeTodoQuick()
  else openTodoQuick()
}

/** 联系人点击：Agent / Bot 切换当前会话。 */
function handleContactSelect(entity: SessionEntity): void {
  void chat.switchEntity(entity)
}

function submitFromInput(): void {
  if (todoQuickOpen.value) {
    void submitTodoFromInput()
    return
  }
  // Enter 三层语义（与 Flutter 一致）：面板可见=确认高亮项；命令分派；正常发送
  if (commandPanel.state.visible) {
    confirmCommand(commandPanel.state.selectedIndex)
    return
  }
  // 模型浮层可见时 Enter 确认模型选择（不发送消息）
  if (modelPickerOpen.value && modelPickerRef.value) {
    void modelPickerRef.value.confirm()
    return
  }
  const value = message.value.trim()
  const hasAttachments = attachmentStore.value.state.items.length > 0
  // 输入为空且无附件不发送；有附件时允许说明为空（用默认文案）
  if (!value && !hasAttachments) return
  // 单独的 Bot 引用留在输入框等待正文，不清空、不导航。
  const mention = matchBotMention(value, bots.value)
  if (mention && !value.slice(mention.prefix.length).trim() && !hasAttachments) return
  // 按下发送即入历史（命令与普通文本同路，不看后续成败）
  addInputHistory(value)
  if (value.startsWith('/')) {
    if (findExactCommand(value)?.name !== 'help') void setHelpOpen(false)
    dispatchCommand(value)
    return
  }
  void setHelpOpen(false)
  if (hasAttachments) {
    void sendWithAttachments(value)
    return
  }
  message.value = ''
  // 流式进行中由 chat.send 排队（->next task: 气泡，流结束续发）
  void chat.send(value)
}

/** 创建成功才清空输入；失败保留内容，保存期间避免重复提交。 */
async function submitTodoFromInput(): Promise<void> {
  const value = message.value.trim()
  if (!value.replace(/^!\s*/, '').trim() || todoSubmitting.value) return
  todoSubmitting.value = true
  try {
    await addTodo(value)
    addInputHistory(value)
    if (message.value.trim() === value) {
      message.value = ''
      closeTodoQuick()
    }
  } catch (error) {
    showToast(`添加待办失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  } finally {
    todoSubmitting.value = false
  }
}

/** 命令参数与目标模式共用创建逻辑，保留 ! 前缀标记重要。 */
async function addTodo(argument: string): Promise<void> {
  const content = argument.replace(/^!\s*/, '').trim()
  await todoStore.add({title: '', content, type: TODO_TYPE_DEFAULT}, argument.trimStart().startsWith('!'))
  showToast(`已添加待办：${content}`)
}

/** 发送命令：精确匹配直接执行；`/名 参数` 剥前缀执行；不匹配丢弃不发 AI。 */
function dispatchCommand(value: string): void {
  message.value = ''
  const exact = findExactCommand(value)
  if (exact) {
    void executeCommand(exact.name, '')
    return
  }
  const prepared = matchPrepareCommand(value)
  if (prepared) void executeCommand(prepared.command.name, prepared.argument)
}

/** 面板确认命令：immediate 清空输入框执行；prepareInput 写 `/名 ` 等补参。 */
function confirmCommand(index: number): void {
  const entry = commandPanel.state.items[index]
  if (!entry) return
  if (commandPanel.state.trigger === '@') {
    const at = message.value.lastIndexOf('@')
    if (at < 0) return
    // 多留一个空格，让光标落在引用背景的右侧。
    const next = `${message.value.slice(0, at)}@${entry.name}  `
    setInputText(next)
    commandPanel.dismiss(next)
    composerInput.value?.focus()
    return
  }
  if (entry.behavior === 'prepareInput') {
    const next = `/${entry.name} `
    setInputText(next)
    // 按补参后的尾段记 dismiss：刚确认的面板不复活，片段再变才恢复
    commandPanel.dismiss(next)
  } else {
    commandPanel.dismiss(message.value)
    // /file 保留 '/' 之前的文本，选择文件后只替换最后一个命令片段
    if (entry.name !== 'file') message.value = ''
    void executeCommand(entry.name, '')
  }
  composerInput.value?.focus()
}

/**
 * ↑↓：命令面板 → 模型浮层 → 输入历史。
 */
function handleArrow(event: KeyboardEvent, delta: number): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (commandPanel.state.visible) {
    event.preventDefault()
    commandPanel.move(delta)
  } else if (modelPickerOpen.value && modelPickerRef.value) {
    event.preventDefault()
    modelPickerRef.value.move(delta)
  } else if (!isHistoryBoundary(composerInput.value, delta)) {
    return
  } else if (delta < 0 && inputHistory.length) {
    event.preventDefault()
    showPreviousInput()
  } else if (delta > 0 && historyIndex !== -1) {
    event.preventDefault()
    showNextInput()
  }
}

/** Tab：命令面板/模型浮层可见时确认高亮项，否则放行焦点转移。 */
function handleTab(event: KeyboardEvent): void {
  if (commandPanel.state.visible) {
    event.preventDefault()
    confirmCommand(commandPanel.state.selectedIndex)
  } else if (modelPickerOpen.value && modelPickerRef.value) {
    event.preventDefault()
    void modelPickerRef.value.confirm()
  }
}

/** Esc 级联：命令面板 → 帮助 → 模型浮层 → 卡片菜单 → 待办目标 → 提问 → 取消发送 */
function handleComposerEsc(): void {
  if (commandPanel.state.visible) {
    commandPanel.dismiss(message.value)
    return
  }
  if (helpOpen.value) {
    void setHelpOpen(false)
    return
  }
  if (modelPickerOpen.value) {
    modelPickerOpen.value = false
    return
  }
  if (cardMenu.value) {
    closeCardMenu()
    return
  }
  if (compactMenuOpen.value) {
    closeCompactMenu()
    return
  }
  if (todoQuickOpen.value) {
    closeTodoQuick()
    return
  }
  if (chat.state.question) {
    chat.cancelQuestion()
    return
  }
  if (chat.busy) chat.cancel()
}

/** / 命令执行分派（依赖后续阶段窗口的先给占位提示）。 */
async function executeCommand(name: string, argument: string): Promise<void> {
  const local = (text: string) => chat.addLocalMessage(text)
  try {
    switch (name) {
      case 'help': {
        await setHelpOpen(true)
        return
      }
      case 'palette': {
        colorPaletteOpen.value = true
        return
      }
      case 'test':
        await chat.send('这是一条测试消息，请回答收到。')
        return
      case 'test-ui':
        await chat.addLocalNotice('模拟UI命令生成')
        await local(TEST_UI_MESSAGE)
        return
      case 'clear':
        await clearCurrentContext()
        return
      case 'compact':
        if (chat.state.activeEntityKey !== 'agent') {
          await local('压缩上下文仅对主 Agent 可用')
          return
        }
        await local('正在压缩对话上下文…')
        await agentClient.compact()
        chat.conversation(chat.state.activeEntityKey).revision++
        await local('已压缩对话上下文')
        return
      case 'status': {
        if (chat.state.activeEntityKey !== 'agent') {
          await local('查看上下文状态仅对主 Agent 可用')
          return
        }
        const s = await agentClient.status()
        await local(
            [
              `上下文长度：${String(s.totalTokens ?? '-')} / ${String(s.maxTokens ?? '-')} tokens（${String(s.usagePercent ?? '-')}%）`,
              `消息数：${String(s.messageCount ?? '-')}，事件数：${String(s.eventCount ?? '-')}`,
              `轮次：${String(s.turn ?? '-')}，步骤：${String(s.step ?? '-')}`,
              s.lastCompactionAt ? `上次压缩：${String(s.lastCompactionAt)}` : '尚未压缩',
            ].join('\n'),
        )
        return
      }
      case 'file': {
        const selected = await window.parallax.attachments.pickFile()
        if (!selected) return
        // 只替换最后一个命令片段，保留 '/' 之前的正文
        const current = message.value
        const slash = current.lastIndexOf('/')
        const prefix = slash < 0 ? '' : current.slice(0, slash)
        message.value = `${prefix}${selected} `
        composerInput.value?.focus()
        return
      }
      case 'todo': {
        if (argument.trim()) await addTodo(argument)
        else {
          setInputText('/todo ')
          commandPanel.dismiss('/todo ')
          composerInput.value?.focus()
        }
        return
      }
      case 'rollback': {
        const result = await window.parallax.undo.last()
        await local(result || '没有可回滚的文件改动')
        return
      }
      case 'retry':
        await chat.retryLast()
        return
      case 'copy': {
        const snapshot = await window.parallax.session.current(chat.state.activeEntityKey)
        if (!snapshot.messages.length) {
          await local('当前没有可复制的对话内容')
          return
        }
        await navigator.clipboard.writeText(JSON.stringify(snapshot.messages, null, 2))
        await local('已复制当前会话的消息 JSON')
        return
      }
      case 'copy-txt': {
        const messages = chat.state.messages
        if (!messages.length) {
          await local('当前没有可复制的对话内容')
          return
        }
        const text = messages
            .map((item) => `${item.internalEvent ? '[应用通知]' : item.isUser ? '[用户]' : `[${activeBotCard.value?.name ?? 'Parallax'}]`} ${item.text}`)
            .join('\n\n')
        await navigator.clipboard.writeText(text)
        await local('已复制当前对话文本')
        return
      }
      default:
        return
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (name === 'todo') showToast(`待办操作失败：${detail}`, 'error')
    else await chat.addLocalMessage(`命令执行失败：${detail}`)
  }
}

/** 清空当前会话并新开一个；Bot 对话清空后返回主对话，与 /clear 共用同一操作。 */
async function clearCurrentContext(): Promise<void> {
  if (cardExpanded.value) return chat.clearContext()
  const clearedEntityKey = chat.state.activeEntityKey
  const returnToAgent = chat.activeEntity.kind === 'bot'
  await chat.clearContext()
  if (chat.state.activeEntityKey !== clearedEntityKey) return
  attachmentStore.value.clear()
  message.value = ''
  if (returnToAgent && chat.state.activeEntityKey === clearedEntityKey) {
    await chat.switchEntity({ kind: 'agent' })
  }
  if (!conversationVisible.value) showToast('上下文已清空', 'success', 1500)
}

function handleDocumentClick(event: MouseEvent): void {
  if (modelPickerOpen.value && modelChipWrap.value && !modelChipWrap.value.contains(event.target as Node)) {
    modelPickerOpen.value = false
  }
  if (cardMenu.value && !cardMenuTrigger?.contains(event.target as Node) &&
      !cardMenuPanel.value?.contains(event.target as Node)) {
    closeCardMenu()
  }
  if (compactMenuOpen.value && !compactMenuTrigger.value?.contains(event.target as Node) &&
      !compactMenuPanel.value?.contains(event.target as Node)) {
    closeCompactMenu()
  }
}

function closeCardMenu(restoreFocus = false): void {
  if (restoreFocus) cardMenuTrigger?.focus()
  cardMenu.value = null
  cardMenuTrigger = null
}

async function toggleCardMenu(menu: CardMenu, event: MouseEvent): Promise<void> {
  if (cardMenu.value === menu) {
    closeCardMenu()
    return
  }
  cardMenuTrigger = event.currentTarget as HTMLElement
  cardMenu.value = menu
  await nextTick()
  cardMenuPanel.value?.querySelector('button')?.focus()
}

async function selectPersonality(value: AgentPersonality): Promise<void> {
  closeCardMenu(true)
  try {
    const saved = await window.parallax.prefs.savePersonality(value)
    personality.value = saved as AgentPersonality
    showToast(`已切换为${PERSONALITY_LABELS[value]}风格`)
  } catch (error) {
    await chat.addLocalMessage(`性格切换失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function selectConversationPosition(position: ConversationPosition): Promise<void> {
  closeCardMenu(true)
  try {
    await window.parallax.summon.moveConversation(position)
  } catch (error) {
    showToast(`移动对话卡失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

const cleanup: Array<() => void> = []

function handleWindowFocus(): void {
  // 重新获得焦点后解除失焦隐藏；期间到达的新回复按既有规则显示，没有新内容则保持收起。
  messageCardBlurHidden.value = false
  if (!document.hasFocus() || settingsOpen.value || usageOpen.value || activeDrawer.value ||
      conversationDetailOpen.value || attachmentViewer.value ||
      modelPickerOpen.value || cardMenu.value || compactMenuOpen.value) return
  composerInput.value?.focus()
}

onMounted(async () => {
  window.addEventListener('keydown', handleDrawerEscape)
  window.addEventListener('mousemove', handleSummonMouseMove)
  themeDark.value = document.documentElement.dataset.theme === 'dark'
  themeObserver = new MutationObserver(() => {
    themeDark.value = document.documentElement.dataset.theme === 'dark'
  })
  themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']})
  frameGlow.value = frameGlowColors[Math.floor(Math.random() * frameGlowColors.length)]
  frameGlowTimer = setInterval(changeFrameGlow, 60 * 60 * 1000)
  window.addEventListener('focus', handleWindowFocus)
  handleWindowFocus()
  const api = window.parallax
  if (!api) return
  try {
    personality.value = await api.prefs.getPersonality() as AgentPersonality
  } catch {
    // 读取失败时沿用默认性格，保存时仍会显示明确错误。
  }
  runtime.value = await api.getRuntimeStatus()
  settings.value = await api.getSettings()
  applyUserProfile(settings.value)
  if (cardExpanded.value) cleanup.push(connectConversation())
  else {
    cleanup.push(serveConversation(conversationVisible, clearCurrentContext))
    cleanup.push(api.sidePanel.onVisibilityChanged(visible => { sidePanelVisible.value = visible }))
    void api.summon.syncWindowVisibility()
    cardMetrics.value = await api.summon.getMetrics().catch(() => null)
    void api.summon.setHelp(false)
    scheduleCardResize()
  }
  cleanup.push(
      api.onRuntimeStatusChanged((status) => {
        runtime.value = status
      }),
      api.onSettingsChanged((value) => {
        settings.value = value
        applyUserProfile(value)
      }),
      // Shift+Ctrl+V 全局热键：主进程读到附件后推给卡片输入框
      api.attachments.onClipboardPush((result) => {
        if (result) void addClipboardAttachment(result)
      }),
      // 最大化状态以主进程推送为准；卡片不可最大化，保留通用窗口行为
      api.window.onMaximizedChanged((maximized) => {
        isMaximized.value = maximized
      }),
      // 卡片每次显示时主进程推送：聚焦输入框
      api.summon.onFocusInput(() => {
        composerInput.value?.focus()
        void api.notification.setInputContext(chat.state.question?.entityKey ?? chat.state.activeEntityKey)
      }),
      api.summon.onDismissMessage(() => {
        // 失焦时「更多」菜单与消息卡一并收起。
        closeCompactMenu()
        if (!cardExpanded.value && (!conversationVisible.value || messageCardReopened.value || chat.transient.message) &&
            !helpOpen.value) {
          // 失焦期间保持隐藏，等待动画结束或新回复到达也不重新弹出。
          messageCardBlurHidden.value = true
          dismissCurrentMessage()
        }
      }),
      // 显示、隐藏保留对话卡展开状态；隐藏时清掉消息卡当前展示。
      api.summon.onReset((hidden) => {
        // 主进程每次显现会按指针位置设置穿透，这里清空缓存，下次移动时重新同步。
        mousePassthroughActive = null
        messageCardBlurHidden.value = false
        pressOpensMessageCard = false
        if (hidden) {
          conversationDetailOpen.value = false
          closeCardMenu()
          closeCompactMenu()
          if (helpOpen.value) void setHelpOpen(false)
          chat.transient.message = null
          if (!cardExpanded.value) {
            dismissCurrentMessage()
          }
        }
        void nextTick(scheduleCardResize)
      }),
      // 显示器变化或首次显示时下发消息卡高度上限
      api.summon.onMetrics((metrics) => {
        cardMetrics.value = metrics
        scheduleCardResize()
      }),
  )
  if (!cardExpanded.value) {
    await chat.initialize()
    cleanup.push(api.agent.onEvent(event => {
      if (event.type !== 'task.open') return
      const entity = event.payload?.entity as SessionEntity | undefined
      if (entity) void chat.switchEntity(entity).then(() => api.summon.openConversation())
    }))
  }
  await nextTick()
  if (cardExpanded.value) composerInput.value?.focus()
  if (!cardExpanded.value && cardFrame.value) {
    cardResizeObserver = new ResizeObserver(() => {
      if (composerDock.value) composerDockHeight.value = composerDock.value.offsetHeight
      updateCompactMenuOffset()
      scheduleCardResize()
    })
    cardResizeObserver.observe(cardFrame.value)
    if (composerDock.value) cardResizeObserver.observe(composerDock.value)
    if (composerInput.value) cardResizeObserver.observe(composerInput.value)
  }
  scheduleCardResize()
  document.addEventListener('click', handleDocumentClick)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleDrawerEscape)
  window.removeEventListener('mousemove', handleSummonMouseMove)
  themeObserver?.disconnect()
  if (frameGlowTimer) clearInterval(frameGlowTimer)
  window.removeEventListener('focus', handleWindowFocus)
  cardResizeObserver?.disconnect()
  if (cardResizeFrame) cancelAnimationFrame(cardResizeFrame)
  cleanup.forEach((dispose) => dispose())
  document.removeEventListener('click', handleDocumentClick)
})

function minimizeWindow(): void {
  void window.parallax?.window.minimize()
}

async function toggleMaximize(): Promise<void> {
  // 真实状态只由 onMaximizedChanged 推送决定：副屏最大化的返回值不可靠，不能反向覆盖
  await window.parallax?.window.toggleMaximize()
}

function closeWindow(): void {
  void window.parallax?.window.close()
}

</script>

<template>
  <div class="menu-window" :data-frame-glow="frameGlow" data-card
       :data-expanded="cardExpanded || helpOpen ? 'true' : 'false'" :data-help="helpOpen ? 'true' : undefined"
       :data-conversation="cardExpanded || undefined" :style="cardStyle">
    <div ref="cardFrame" class="menu-frame">
      <header class="agent-topbar drag-region">
        <div class="window-actions no-drag">
          <button type="button" aria-label="最小化" title="最小化" @click="minimizeWindow">
            <component :is="minimizeIcon" :size="14"/>
          </button>
          <button type="button" :aria-label="isMaximized ? '还原' : '最大化'"
                  :title="isMaximized ? '还原' : '最大化'" @click="toggleMaximize">
            <component :is="maximizeIcon" :size="14"/>
          </button>
          <button type="button" class="close" aria-label="关闭" title="关闭" @click="closeWindow">
            <component :is="closeIcon" :size="14"/>
          </button>
        </div>
      </header>
      <div class="shell">
        <nav class="side-rail" aria-label="外观设置">
          <img class="side-rail-logo parallax-logo" :src="parallaxIcon" alt="Parallax"/>
          <button type="button" :disabled="themeSwitching"
                  :title="themeDark ? '切换到浅色主题' : '切换到深色主题'"
                  :aria-label="themeDark ? '切换到浅色主题' : '切换到深色主题'"
                  @click="toggleMenuTheme">
            <component :is="themeDark ? sunIcon : moonIcon" :size="20" :stroke-width="1.8" aria-hidden="true"/>
          </button>
          <button type="button" title="切换渐变颜色" aria-label="切换渐变颜色" @click="changeFrameGlow">
            <component :is="paletteIcon" :size="20" :stroke-width="1.8" aria-hidden="true"/>
          </button>
        </nav>
        <div class="content-card">
        <aside v-if="!cardMode" class="panel-sidebar" aria-label="联系人面板">
          <ContactPanel
              :bots="bots"
              :sessions="chat.state.sessions"
              :active-entity-key="chat.state.activeEntityKey"
              :order="contactOrder"
              :sort-disabled="!contactOrderReady || contactOrderSaving"
              @reorder="saveContactOrder"
              @select="handleContactSelect"
              @bot-info="infoBot = $event"
              @create="showToast('创建联系人待接入')"
          />
        </aside>
        <div class="main-column">
          <main class="content" :class="{ idle: !chatMode }">
            <HelpCard v-if="helpOpen" class="card-help-surface" :bots="bots"
                      @close="setHelpOpen(false)" @command="prepareHelpCommand" @bot="prepareHelpBot"/>
            <section v-show="!helpOpen && (cardExpanded || messageCardVisible)"
                     :id="cardExpanded ? undefined : 'summon-message-card'"
                     class="card-message-surface" :aria-label="cardExpanded ? '对话卡' : '消息卡'">
            <div v-if="cardExpanded" class="card-conversation-tools card-conversation-drag" :class="{ 'card-welcome-header': !chatMode }"
              >
              <button v-if="chat.activeEntity.kind === 'bot'" type="button" class="card-back-to-agent" aria-label="返回主对话" title="返回主对话" @click="chat.switchEntity({ kind: 'agent' })">
                <component :is="backToAgentIcon" :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <span v-if="!chatMode" class="card-welcome-label">{{ activeBotCard?.name ?? '新对话' }}</span>
              <button type="button" title="快速移动对话卡位置" aria-label="快速移动对话卡位置"
                      :aria-expanded="cardMenu === 'position'" @click="toggleCardMenu('position', $event)">
                <IconLayoutDistributeHorizontal :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <button type="button" aria-label="关闭对话卡" title="关闭对话卡" @click="closeConversation">
                <component :is="closeIcon" :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <div v-if="cardMenu === 'position'" ref="cardMenuPanel" class="card-action-menu card-position-menu" role="group" aria-label="快速移动对话卡位置">
                <button v-for="(item, position) in CONVERSATION_POSITIONS" :key="position"
                        type="button" class="card-position-option" @click="selectConversationPosition(position)">
                  <component :is="item.icon" :size="16" :stroke-width="1.8" aria-hidden="true"/>
                  <span class="card-action-label">{{ item.label }}</span>
                </button>
              </div>
            </div>
            <KeepAlive :max="6">
              <MessageList v-if="cardExpanded && chatMode" :key="`${chat.state.activeEntityKey}:${chat.conversation(chat.state.activeEntityKey).epoch}`"
                           :entity-key="chat.state.activeEntityKey" class="conversation conversation-filled"
                           @bot-info="infoBot = $event"/>
            </KeepAlive>
            <template v-if="cardExpanded && !chatMode">
              <BotWelcome v-if="activeBotCard" :key="chat.state.activeEntityKey" :bot="activeBotCard"
                          @fill="fillComposer" @send="sendWelcomeMessage">
                <CardWelcome :bot="activeBotCard"/>
              </BotWelcome>
              <CardWelcome v-else/>
            </template>
            <CompactMessage v-if="!cardExpanded && messageCardVisible && (compactView.message || compactView.waiting)" :key="compactKey"
                            :message="compactView.message" :entity-key="compactEntityKey" :bot="compactBot"
                            @bot-info="infoBot = $event"
                            :waiting="compactView.waiting" :streaming="compactView.streaming" :failed="compactView.failed"
                            class="conversation conversation-filled"/>
            <p v-else-if="!cardExpanded && messageCardVisible" class="compact-empty">暂无回复</p>
            <div v-if="cardExpanded" class="card-conversation-tools card-conversation-footer">
              <button type="button" title="查看上下文" aria-label="查看上下文" @click="openConversationDetail">
                <component :is="contextIcon" :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <button type="button" title="清空当前会话" aria-label="清空当前会话" @click="clearCurrentContext">
                <IconEraser :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <button v-if="chat.state.activeEntityKey === 'agent'" type="button" :aria-expanded="cardMenu === 'personality'"
                      :aria-label="`选择性格，当前${PERSONALITY_LABELS[personality]}`"
                      :title="`选择性格，当前${PERSONALITY_LABELS[personality]}`"
                      @click="toggleCardMenu('personality', $event)">
                <IconMoodAnnoyed :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <button type="button" title="帮助" aria-label="帮助" @click="setHelpOpen(true)">
                <IconInfoSquare :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <button v-if="chat.state.activeEntityKey === 'agent'" type="button" class="card-history-button" title="打开会话历史" aria-label="打开会话历史" @click="sessionHistoryOpen = true">
                <IconHistory :size="17" :stroke-width="1.8" aria-hidden="true"/>
              </button>
              <div v-if="cardMenu === 'personality'" ref="cardMenuPanel" class="card-action-menu" role="group" aria-label="选择性格">
                <button v-for="(label, key) in PERSONALITY_LABELS" :key="key" type="button"
                        :aria-pressed="personality === key" @click="selectPersonality(key)">
                  <span class="card-action-label">{{ label }}</span>
                  <span class="card-action-description">{{ PERSONALITY_PRESETS[key] }}</span>
                </button>
              </div>
            </div>
            <div v-if="cardExpanded && conversationDetailOpen" class="card-context-layer">
              <ContextViewer
                :entity-key="chat.state.activeEntityKey"
                :key="`${chat.state.activeEntityKey}:${chat.conversation(chat.state.activeEntityKey).epoch}`"
                :refresh-key="conversationDetailRefreshKey"
                :supports-trace="conversationDetailSupportsTrace"
                initial-tab="context"
                embedded
                @close="conversationDetailOpen = false"
              />
            </div>
            </section>
            <BotWelcome v-if="!cardMode && !chatMode && activeBotCard" :bot="activeBotCard"
                        @fill="fillComposer" @send="sendWelcomeMessage">
              <WelcomeHero :bots="welcomeBots" @select="handleContactSelect"/>
            </BotWelcome>
            <WelcomeHero v-else-if="!chatMode" :bots="welcomeBots"
                         @select="handleContactSelect"/>
            <div ref="composerDock" class="composer-area">
              <Palette
                  v-if="commandPanel.state.visible"
                  class="composer-palette"
                  :title="`${commandPanel.state.trigger === '@' ? 'Bot' : '命令'}（${commandPanel.state.items.length}）`"
                  :prefix="commandPanel.state.trigger"
                  :items="commandPanel.state.items"
                  :selected-index="commandPanel.state.selectedIndex"
                  @select="confirmCommand"
              />
              <QuestionCard v-if="cardExpanded || !conversationVisible" class="composer-question"/>
              <div class="composer-row">
            <div class="composer-dock">
              <div v-if="todoQuickOpen" class="bot-target" role="status">
                <component :is="todoComposerIcon" :size="20" :stroke-width="1.8" aria-hidden="true"/>
                <strong class="bot-target-name">添加待办事项</strong>
                <span class="bot-target-hint">Enter 保存，Ctrl+Enter 换行</span>
                <button class="bot-target-cancel" type="button" aria-label="取消添加待办事项" title="取消添加待办事项"
                        @click="closeTodoQuick">
                  <component :is="closeIcon" :size="14" :stroke-width="1.8" aria-hidden="true"/>
                </button>
              </div>
              <AttachmentStrip
                  :items="attachmentStore.state.items"
                  :error="attachmentStore.state.error"
                  @remove="attachmentStore.remove"
                  @open="openAttachment"
              />
              <form class="composer" @submit.prevent="submitFromInput">
                <img v-if="!cardExpanded" class="composer-logo parallax-logo" :src="parallaxIcon" alt="Parallax" draggable="false"/>
              <div class="composer-input-wrap">
                <div v-if="!message && !composerComposing" class="composer-hint" aria-hidden="true">
                  <template v-if="cardExpanded">输入<span class="composer-hint-command">/</span>快速使用命令，<span class="composer-hint-bot">@</span>Bot调用机器人完成任务。</template>
                  <template v-else>{{ activeBotCard ? '问问' + activeBotCard.name + '...' : '问问Parallax...' }}</template>
                </div>
                <!-- 引用高亮层：排版与 textarea 完全一致，只负责给 @Bot 引用上色 -->
                <div v-if="mentionHighlightVisible" class="composer-highlight" aria-hidden="true">
                  <div class="composer-highlight-inner" :style="{ transform: `translateY(-${composerHighlightOffset}px)` }">
                    <span v-for="(segment, index) in mentionSegments" :key="index"
                          :class="{ 'composer-mention': segment.mention }">{{ segment.text }}</span>
                  </div>
                </div>
              <textarea
                  ref="composerInput"
                  v-model="message"
                  rows="1"
                  :class="{ 'composer-input-masked': mentionHighlightVisible }"
                  :aria-label="todoQuickOpen ? '待办内容（Enter 保存，Ctrl+Enter 换行）' : '输入任务'"
                  @paste="handleComposerPaste"
                  spellcheck="false"
                  @scroll="handleComposerScroll"
                  @compositionstart="composerComposing = true"
                  @compositionend="composerComposing = false"
                  @keydown="handleComposerKeydown"
                  @keydown.enter.exact.prevent="submitFromInput"
                  @keydown.esc.stop.prevent="handleComposerEsc"
                  @keydown.up="handleArrow($event, -1)"
                  @keydown.down="handleArrow($event, 1)"
                  @keydown.tab.exact="handleTab($event)"
              />
              </div>
                <div v-if="cardExpanded" class="composer-footer">
                  <div class="agent-composer-tools">
                    <button type="button" title="添加待办" aria-label="添加待办"
                            @click="toggleTodoQuick">
                      <component :is="todoComposerIcon" :size="17" :stroke-width="1.8" aria-hidden="true"/>
                    </button>
                  </div>
                  <button v-if="chat.busy" class="send stop" type="button"
                          aria-label="停止" title="停止" @click="chat.cancel()">
                    <span class="stop-square"/>
                  </button>
                  <button v-else class="send" type="submit" aria-label="发送" title="发送">
                    <img :src="sendUpActiveIcon" alt="" aria-hidden="true"/>
                  </button>
                </div>
              </form>
            </div>
              <div v-if="!cardExpanded" class="compact-composer-toolbar" role="group" aria-label="快捷操作">
                <button ref="compactMenuTrigger" type="button" class="compact-composer-action compact-more-toggle"
                        title="更多" aria-label="更多" aria-haspopup="true" :aria-expanded="compactMenuOpen"
                        @click="toggleCompactMenu">
                  <IconDots :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
                <button type="button" class="compact-composer-action" title="清空上下文" aria-label="清空上下文"
                        @click="clearCurrentContext">
                  <IconEraser :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
                <button type="button" class="compact-composer-action" aria-controls="summon-message-card"
                        :aria-expanded="!helpOpen && messageCardVisible"
                        :title="!helpOpen && messageCardVisible ? '收起消息卡' : '打开消息卡'"
                        :aria-label="!helpOpen && messageCardVisible ? '收起消息卡' : '打开消息卡'"
                        @pointerdown="handleMessageCardPress" @click="toggleMessageCard">
                  <IconMessageDots :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
                <button type="button" class="compact-composer-action" :aria-expanded="conversationVisible"
                        :title="conversationVisible ? '收起对话卡' : '打开对话卡'"
                        :aria-label="conversationVisible ? '收起对话卡' : '打开对话卡'"
                        @click="toggleConversation">
                  <IconPerspective :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
                <button type="button" class="compact-composer-action" :aria-expanded="sidePanelVisible"
                        :title="sidePanelVisible ? '收起资料窗口' : '打开资料窗口'"
                        :aria-label="sidePanelVisible ? '收起资料窗口' : '打开资料窗口'"
                        @pointerdown="handleSidePanelPress" @click="toggleSidePanel">
                  <IconLayoutSidebar :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
                <button v-if="chat.busy" type="button" class="compact-composer-action send stop"
                        aria-label="停止" title="停止" @click="chat.cancel()">
                  <span class="stop-square"/>
                </button>
              </div>
              <div v-if="!cardExpanded && compactMenuOpen" ref="compactMenuPanel" class="compact-more-menu"
                   role="group" aria-label="更多功能" :style="{ left: `${compactMenuOffset}px` }">
                <button type="button" class="compact-more-action" title="帮助" aria-label="帮助"
                        @click="openHelpFromCompactMenu">
                  <IconInfoSquare :size="17" :stroke-width="1.8" aria-hidden="true"/>
                </button>
              </div>
              </div>
            </div>
          </main>
        </div>
        </div>
        <nav class="app-rail" aria-label="应用快捷栏">
          <button v-for="item in drawerItems" :key="item.id" type="button"
                  :title="`打开${item.label}抽屉`" :aria-label="`打开${item.label}抽屉`"
                  class="section-toggle" :aria-pressed="activeDrawer === item.id"
                  @click="toggleDrawer(item.id)">
            <span v-if="typeof item.icon === 'string'" class="rail-icon rail-nav-icon"
                  :style="railIconStyle(item.icon)" aria-hidden="true"/>
            <component :is="item.icon" v-else :size="20" :stroke-width="1.8" aria-hidden="true"/>
          </button>
          <span class="app-rail-spacer"/>
          <button v-for="app in recentApps" :key="app.id" type="button" :title="app.name"
                  :aria-label="`打开${app.name}`" @click="launchPanelApp(app)">
            <span v-if="panelAppIcons[app.id]" class="rail-icon rail-app-icon"
                  :style="railIconStyle(panelAppIcons[app.id])" aria-hidden="true"/>
            <span v-else class="app-rail-app-fallback">{{ app.name.slice(0, 1) }}</span>
          </button>
          <span class="app-rail-divider" aria-hidden="true"/>
          <button type="button" title="Token 用量" aria-label="Token 用量" @click="usageOpen = true">
            <component :is="usageIcon" :size="20" :stroke-width="1.8" aria-hidden="true"/>
          </button>
          <button type="button" title="设置" aria-label="设置" @click="openSettings">
            <component :is="settingIcon" :size="20" :stroke-width="1.8" aria-hidden="true"/>
          </button>
        </nav>
      </div>
      <footer class="bottom-rail" aria-hidden="true"/>
    </div>
    <Transition name="panel-drawer">
      <div v-if="activeDrawer" class="panel-drawer-layer is-right">
        <button class="panel-drawer-backdrop" type="button" aria-label="关闭抽屉" @click="activeDrawer = null"/>
        <aside class="panel-drawer" :aria-label="`${drawerItems.find(item => item.id === activeDrawer)?.label}抽屉`">
          <TodoPage v-if="activeDrawer === 'todos'"/>
          <ArtifactPanel v-if="activeDrawer === 'artifacts'"/>
          <VaultPanel v-if="activeDrawer === 'vault'"/>
          <section v-if="activeDrawer === 'memory'" class="panel-surface memory-panel"><MemoryPage/></section>
        </aside>
      </div>
    </Transition>
    <ImageViewer
        v-if="attachmentViewer"
        :src="attachmentViewer.src"
        :file-name="attachmentViewer.fileName"
        @close="attachmentViewer = null"
    />
    <BotInfoDialog v-if="infoBot" :bot="infoBot" @close="infoBot = null"
                   @use="useInfoBot" @deleted="refreshBotsAfterDelete"/>
    <SessionHistoryDialog v-if="sessionHistoryOpen" @close="sessionHistoryOpen = false"/>
    <SettingsDialog v-if="settingsOpen" @close="settingsOpen = false"/>
    <UsageDialog v-if="usageOpen" @close="usageOpen = false"/>
    <ColorPaletteDialog v-if="colorPaletteOpen" @close="colorPaletteOpen = false"/>
    <ToastViewport />
  </div>
</template>

<style scoped src="./styles/menu-dialogs.css"></style>
<style scoped src="./styles/menu-shell.css"></style>
<style scoped src="./styles/menu-card.css"></style>
<style scoped src="./styles/menu-panels.css"></style>
<style scoped src="./styles/menu-conversation.css"></style>
<style scoped src="../../styles/composer.css"></style>
