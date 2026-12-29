<script setup lang="ts">
/** 资料卡：附着在对话卡一侧，随对话窗口一起展示。 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SidePanelSide, SidePanelState } from '@shared/summon'
import TaskPage from './TaskPage.vue'
import TodoPage from '../menu/pages/TodoPage.vue'
import MemoryPage from '../menu/pages/MemoryPage.vue'
import ArtifactPanel from '../menu/components/drawers/ArtifactPanel.vue'
import VaultPanel from '../menu/components/drawers/VaultPanel.vue'
import SettingsDialog from '../menu/components/SettingsDialog.vue'
import UsageDialog from '../menu/components/UsageDialog.vue'
import ToastViewport from '../../components/ToastViewport.vue'
import { showToast } from '../../services/toast'
import { IPC } from '@shared/channels'
import viewerAppIcon from '@assets/svg/markdown.svg'
import photoAppIcon from '@assets/svg/照片.svg'
import parallaxIcon from '@assets/logo.svg'
import {
  IconSubtask,
  IconWaveSawTool,
  IconFilter2,
  IconArchive,
  IconKey,
  IconSettings,
  IconDeviceAnalytics,
  IconColorSwatchOff,
  IconColorSwatch,
} from '@tabler/icons-vue'

type Page = 'task' | 'todos' | 'memory' | 'artifacts' | 'vault' | 'settings' | 'usage'
const page = ref<Page>('todos')
const navigationElement = ref<HTMLElement | null>(null)
const rootElement = ref<HTMLElement | null>(null)
/** 展开且对话窗口可见时为 true；收起或窗口隐藏时开始密码本自动锁定计时。 */
const visible = ref(false)
const side = ref<SidePanelSide>('right')
const fullscreen = ref(false)
function applyState(state: SidePanelState): void {
  visible.value = state.expanded && state.conversationVisible
  side.value = state.side === 'left' ? 'left' : 'right'
  fullscreen.value = Boolean(state.fullscreen)
}
const stopStateChanged = window.parallax.sidePanel.onStateChanged(applyState)
const vaultVisited = ref(false)
// 切页和隐藏都保留组件与草稿，离开密码本后统一由主进程计时锁定。
watch([page, visible], ([current, shown]) => {
  if (current === 'vault') vaultVisited.value = true
  void window.parallax.invoke(IPC.vaultSetActive, current === 'vault' && shown)
    .catch(() => showToast('密码本自动锁定计时更新失败', 'error'))
}, { flush: 'sync' })
const themeDark = ref(document.documentElement.dataset.theme === 'dark')
const themeSwitching = ref(false)
const themeObserver = new MutationObserver(() => {
  themeDark.value = document.documentElement.dataset.theme === 'dark'
})
async function toggleTheme(): Promise<void> {
  if (themeSwitching.value) return
  themeSwitching.value = true
  try {
    document.documentElement.dataset.theme = await window.parallax.prefs.saveMenuTheme(!themeDark.value)
  } catch (error) {
    showToast(`切换主题失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  } finally {
    themeSwitching.value = false
  }
}
const navigation: { id: Page; label: string; icon: typeof IconSubtask }[] = [
  { id: 'todos', label: '待办', icon: IconWaveSawTool },
  { id: 'task', label: '任务', icon: IconSubtask },
  { id: 'memory', label: '记忆', icon: IconFilter2 },
  { id: 'artifacts', label: '成品', icon: IconArchive },
  { id: 'vault', label: '密码本', icon: IconKey },
]
/** 上下键只切换窗口内页面，顺序与导航栏一致，跳过主题与外部应用。 */
const pageOrder: readonly Page[] = [...navigation.map(item => item.id), 'usage', 'settings']
/** 底部入口按从上到下排列，设置固定在最底部。 */
const applications = [
  { id: 'photo', label: '图片应用', icon: photoAppIcon, channel: IPC.photoLaunch },
  { id: 'viewer', label: 'Markdown 查看器', icon: viewerAppIcon, channel: IPC.viewerLaunch },
]
/** SVG 内联地址含单引号，CSS 地址统一用双引号包裹，避免遮罩解析失败。 */
function appIconStyle(icon: string): Record<string, string> {
  return { '--app-icon': `url("${icon}")` }
}
async function launchApplication(app: typeof applications[number]): Promise<void> {
  try {
    const launched = await window.parallax.invoke(app.channel)
    if (!launched) throw new Error('启动失败')
    await window.parallax.panel.recordRecent('apps', app.id).catch(() => {})
  } catch {
    showToast(`无法打开${app.label}`, 'error')
  }
}
const stopNavigate = window.parallax.sidePanel.onNavigate((value) => {
  if (pageOrder.includes(value as Page)) page.value = value as Page
})
function closePanel(): void { void window.parallax.sidePanel.close() }
function handleKeydown(event: KeyboardEvent): void {
  // 只在焦点位于资料卡内部时响应，避免占用对话区输入框的 Esc。
  const target = event.target
  if (rootElement.value && target instanceof Node && !rootElement.value.contains(target)) return
  if (event.key === 'Escape' && !event.defaultPrevented && page.value !== 'settings') closePanel()
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  // 编辑、选择控件与模态窗口保留自己的方向键操作。
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"], [role="spinbutton"], [role="slider"], [role="listbox"], [role="menu"], [role="tree"], [role="grid"]'))) return
  if (document.querySelector('dialog[open], [aria-modal="true"]')) return
  event.preventDefault()
  const offset = event.key === 'ArrowDown' ? 1 : -1
  page.value = pageOrder[(pageOrder.indexOf(page.value) + offset + pageOrder.length) % pageOrder.length]
  // 焦点跟随当前导航项，避免留在即将卸载的页面控件上。
  void nextTick(() => navigationElement.value?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus())
}
onMounted(() => {
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  document.addEventListener('keydown', handleKeydown)
  void window.parallax.sidePanel.getState().then(applyState).catch(() => {})
})
onBeforeUnmount(() => {
  themeObserver.disconnect()
  stopNavigate()
  stopStateChanged()
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div ref="rootElement" class="side-shell" :class="{ 'side-shell-right': side === 'right', 'side-shell-fullscreen': fullscreen }">
    <nav ref="navigationElement" class="side-nav" aria-label="资料导航">
      <img class="side-nav-logo parallax-logo" :src="parallaxIcon" alt="Parallax"/>
      <button type="button" :disabled="themeSwitching"
              :aria-label="themeDark ? '切换到浅色主题' : '切换到深色主题'" @click="toggleTheme">
        <component :is="themeDark ? IconColorSwatchOff : IconColorSwatch" :size="18" :stroke-width="1.8" aria-hidden="true"/>
      </button>
      <span class="side-nav-divider" aria-hidden="true"/>
      <button v-for="item in navigation" :key="item.id" type="button" :aria-label="item.label"
              :class="{ active: page === item.id }" :aria-current="page === item.id ? 'page' : undefined"
              @click="page = item.id"><component :is="item.icon" :size="21" :stroke-width="1.8" aria-hidden="true"/></button>
      <div class="side-nav-bottom">
        <button v-for="app in applications" :key="app.id" type="button" :aria-label="`打开${app.label}`" @click="launchApplication(app)">
          <span class="side-app-icon" :style="appIconStyle(app.icon)" aria-hidden="true"/>
        </button>
        <span class="side-nav-divider" aria-hidden="true"/>
        <button type="button" aria-label="查看用量" :class="{ active: page === 'usage' }" :aria-current="page === 'usage' ? 'page' : undefined" @click="page = 'usage'">
          <IconDeviceAnalytics :size="21" :stroke-width="1.8" aria-hidden="true"/>
        </button>
        <button type="button" aria-label="设置" :class="{ active: page === 'settings' }" :aria-current="page === 'settings' ? 'page' : undefined" @click="page = 'settings'">
          <IconSettings :size="21" :stroke-width="1.8" aria-hidden="true"/>
        </button>
      </div>
    </nav>
    <main class="side-main">
      <TaskPage v-if="page === 'task'"/>
      <TodoPage v-else-if="page === 'todos'"/>
      <MemoryPage v-else-if="page === 'memory'"/>
      <ArtifactPanel v-else-if="page === 'artifacts'"/>
      <SettingsDialog v-else-if="page === 'settings'" embedded @close="closePanel"/>
      <UsageDialog v-else-if="page === 'usage'" embedded @close="closePanel"/>
      <VaultPanel v-if="vaultVisited" v-show="page === 'vault'" :lock-on-unmount="false"/>
    </main>
    <ToastViewport/>
  </div>
</template>

<style scoped>
.side-shell { position: absolute; top: 8px; bottom: 8px; left: 16px; right: 0; display: flex; min-height: 0; overflow: hidden; border: 1px solid var(--line-soft); border-right-color: var(--line-strong); border-radius: var(--radius-window) 0 0 var(--radius-window); background: var(--agent-bg); box-shadow: var(--shadow-window); color: var(--ink); font-family: var(--font-ui); }
.side-shell-right { left: 0; right: 16px; flex-direction: row-reverse; border-right-color: var(--line-soft); border-left-color: var(--line-strong); border-radius: 0 var(--radius-window) var(--radius-window) 0; }
/* 全屏贴满工作区：去掉外侧阴影留白、外沿圆角与投影；两张卡片直接相接，接缝侧不再绘制分割线。 */
.side-shell-fullscreen {
  top: 0;
  bottom: 0;
  left: 0;
  right: 0;
  border-right-color: transparent;
  border-radius: 0;
  box-shadow: none;
}
.side-shell-right.side-shell-fullscreen {
  top: 0;
  bottom: 0;
  left: 0;
  right: 0;
  border-left-color: transparent;
  border-radius: 0;
  box-shadow: none;
}
.side-nav { display: flex; flex: none; flex-direction: column; align-items: center; gap: 12px; width: 56px; padding: 24px 8px 12px; border-right: 1px solid var(--agent-rule); background: var(--agent-frame-bg); }
.side-shell-right .side-nav { border-right: 0; border-left: 1px solid var(--agent-rule); }
.side-nav-logo { flex: none; width: 26px; height: 26px; object-fit: contain; }
.side-nav-bottom { display: flex; flex-direction: column; align-items: center; gap: 12px; margin-top: auto; padding-top: 12px; }
.side-nav-divider { flex: none; width: 20px; height: 1px; background: var(--ink3); opacity: 0.25; }
.side-app-icon { display: block; width: 21px; height: 21px; background: currentColor; -webkit-mask: var(--app-icon) center / contain no-repeat; mask: var(--app-icon) center / contain no-repeat; }
.side-nav button { position: relative; display: grid; flex: none; place-items: center; width: 36px; height: 36px; border-radius: var(--radius-control); color: var(--ink3); }
.side-nav button:hover { background: var(--hover); color: var(--ink); }
.side-nav button.active { color: var(--ink); }
.side-nav button.active::before { content: ''; position: absolute; left: -10px; top: 7px; bottom: 7px; width: 3px; border-radius: var(--radius-pill); background: var(--accent); }
.side-shell-right .side-nav button.active::before { left: auto; right: -10px; }
.side-main { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; overflow: hidden; background: var(--sunken); }
.side-main :deep(.memory-page), .side-main :deep(.demo-products) { background: var(--sunken); }
.side-nav { border-right-color: var(--line-strong); }
.side-shell-right .side-nav { border-left-color: var(--line-strong); }

/* 资料卡各页面统一：同一底色、18px 横向内容宽度、居中标题与更明显的页头分割线。 */
.side-main :deep(.todo-page),
.side-main :deep(.task-page),
.side-main :deep(.memory-page),
.side-main :deep(.demo-products),
.side-main :deep(.vault-panel),
.side-main :deep(.usage-panel.embedded),
.side-main :deep(.settings-panel.embedded) {
  background: var(--sunken);
}

/* 待办 */
.side-main :deep(.todo-page) { --page-pad: 0px; }
.side-main :deep(.todo-page:not(.editing-page)) { padding: 0 18px 14px; }
.side-main :deep(.todo-page .head) {
  position: relative;
  justify-content: center;
  padding: 18px var(--page-pad, 0px) 14px;
  border-bottom: 1px solid var(--line-strong);
}
.side-main :deep(.todo-page .head h1) {
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.side-main :deep(.todo-page .head .todo-add) {
  position: absolute;
  top: 50%;
  right: var(--page-pad, 0px);
  transform: translateY(-50%);
}

/* 任务 */
.side-main :deep(.task-page) { padding: 0 18px 14px; }
.side-main :deep(.task-page .task-head) {
  position: relative;
  justify-content: center;
  margin-bottom: 0;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--line-strong);
}
.side-main :deep(.task-page .task-head h1) {
  margin: 0;
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.side-main :deep(.task-page .task-head > button) {
  position: absolute;
  top: 50%;
  right: 0;
  transform: translateY(-50%);
}

/* 记忆与成品共用页头样式 */
.side-main :deep(.memory-page),
.side-main :deep(.demo-products) { padding: 0 18px 14px; }
/* 记忆页仅列表缩进，页头与工具栏保持与其他页面一致的左侧基准。 */
.side-main :deep(.memory-page .memory-list) { padding-left: 18px; }
.side-main :deep(.demo-products) {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  border-radius: 0;
}
.side-main :deep(.memory-page .panel-page-heading),
.side-main :deep(.demo-products .panel-page-heading) {
  position: relative;
  flex: none;
  justify-content: center;
  margin-bottom: 14px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--line-strong);
}
.side-main :deep(.memory-page .panel-page-title),
.side-main :deep(.demo-products .panel-page-title) {
  flex: none;
  margin: 0;
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.side-main :deep(.demo-products .panel-page-title button) { text-align: center; }
.side-main :deep(.memory-page .memory-help) {
  position: absolute;
  top: 50%;
  right: 0;
  transform: translateY(-50%);
}
.side-main :deep(.demo-products .panel-page-heading .artifact-heading-action) {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
}
.side-main :deep(.demo-products .panel-page-heading .artifact-heading-action:nth-of-type(1)) { right: 34px; }
.side-main :deep(.demo-products .panel-page-heading .artifact-heading-action:nth-of-type(2)) { right: 0; }

/* 密码本 */
.side-main :deep(.vault-panel) { padding: 0 18px 14px; }
.side-main :deep(.vault-head) {
  position: relative;
  justify-content: center;
  margin-bottom: 14px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--line-strong);
}
.side-main :deep(.vault-head h1) {
  margin: 0;
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.side-main :deep(.vault-head .vault-meta) {
  position: absolute;
  top: 50%;
  left: 0;
  flex: none;
  max-width: 30%;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateY(-50%);
}
.side-main :deep(.vault-head > .icon-action) {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
}
.side-main :deep(.vault-head > .icon-action:nth-last-child(2)) { right: 32px; }
.side-main :deep(.vault-head > .icon-action:last-child) { right: 0; }
.side-main :deep(.vault-search) { margin: 0 0 14px; }
.side-main :deep(.vault-content) { padding: 0 0 14px; }
.side-main :deep(.vault-error) { padding: 4px 0; }
.side-main :deep(.entry-form) { padding: 0 0 14px; }

/* 用量 */
.side-main :deep(.usage-panel.embedded) { padding: 0 18px 14px; }
.side-main :deep(.usage-panel.embedded .usage-head) {
  align-items: center;
  gap: 4px;
  margin-bottom: 14px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--line-strong);
  text-align: center;
}
.side-main :deep(.usage-panel.embedded .usage-head h2) {
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
}
.side-main :deep(.usage-panel.embedded .usage-note) {
  flex: none;
  font-size: 12px;
}
.side-main :deep(.usage-panel.embedded .usage-body) { margin-top: 0; }

/* 设置 */
.side-main :deep(.settings-panel.embedded) { padding: 0 18px 14px; }
.side-main :deep(.settings-panel.embedded .settings-head) {
  position: relative;
  justify-content: center;
  margin-bottom: 10px;
  padding: 18px 0 14px;
  border-bottom: 1px solid var(--line-strong);
}
.side-main :deep(.settings-panel.embedded .settings-head h2) {
  flex: none;
  color: var(--heading);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.side-main :deep(.settings-panel.embedded .settings-close) {
  position: absolute;
  top: 50%;
  right: 0;
  transform: translateY(-50%);
}
.side-main :deep(.settings-panel.embedded .settings-tabs) {
  margin-top: 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}
.side-main :deep(.settings-panel.embedded .settings-tabs button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.side-main :deep(.settings-panel.embedded .settings-tabs button.active) {
  background: var(--panel-card-bg);
}
.side-main :deep(.settings-panel.embedded .settings-card) {
  border-color: var(--line);
  background: var(--panel-card-bg);
}
.side-main :deep(.settings-panel.embedded .settings-foot) { border-top-color: var(--line-strong); }
</style>
