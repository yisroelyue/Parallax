<script setup lang="ts">
/** 资料侧窗：页面只在此窗口展示，唤出卡保持纯对话。 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
import { IconSubtask, IconWaveSawTool, IconFilter2, IconArchive, IconKey, IconSettings, IconDeviceAnalytics, IconColorSwatchOff, IconColorSwatch } from '@tabler/icons-vue'

type Page = 'task' | 'todos' | 'memory' | 'artifacts' | 'vault' | 'settings' | 'usage'
const page = ref<Page>('todos')
const navigationElement = ref<HTMLElement | null>(null)
const visible = ref(false)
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
const side = ref<'left' | 'right'>('left')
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
const stopVisibilityChanged = window.parallax.sidePanel.onVisibilityChanged((value) => {
  visible.value = value
})
let settingsRevision = 0
const stopSettingsChanged = window.parallax.onSettingsChanged((settings) => {
  settingsRevision += 1
  side.value = settings.sidePanelSide
})
function closePanel(): void { void window.parallax.sidePanel.close() }
function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented && page.value !== 'settings') closePanel()
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  // 编辑、选择控件与模态窗口保留自己的方向键操作。
  const target = event.target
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
  const revision = settingsRevision
  void window.parallax.getSettings().then((settings) => {
    if (revision === settingsRevision) side.value = settings.sidePanelSide
  }).catch(() => {})
})
onBeforeUnmount(() => {
  themeObserver.disconnect()
  stopNavigate()
  stopVisibilityChanged()
  stopSettingsChanged()
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div class="side-shell" :class="{ 'side-shell-right': side === 'right' }">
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
.side-shell { position: relative; display: flex; width: 100%; height: 100vh; min-height: 0; overflow: hidden; background: var(--agent-bg); color: var(--ink); font-family: var(--font-ui); }
.side-shell-right { flex-direction: row-reverse; }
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
</style>
