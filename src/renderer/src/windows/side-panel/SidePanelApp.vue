<script setup lang="ts">
/** 资料侧窗：页面只在此窗口展示，唤出卡保持纯对话。 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import TaskPage from './TaskPage.vue'
import TodoPage from '../menu/pages/TodoPage.vue'
import MemoryPage from '../menu/pages/MemoryPage.vue'
import ArtifactPanel from '../menu/components/drawers/ArtifactPanel.vue'
import VaultPanel from '../menu/components/drawers/VaultPanel.vue'
import SettingsDialog from '../menu/components/SettingsDialog.vue'
import ToastViewport from '../../components/ToastViewport.vue'

type Page = 'task' | 'todos' | 'memory' | 'artifacts' | 'vault' | 'settings'
const page = ref<Page>('todos')
const validPages: readonly Page[] = ['task', 'todos', 'memory', 'artifacts', 'vault', 'settings']
const stopNavigate = window.parallax.sidePanel.onNavigate((value) => {
  if (validPages.includes(value as Page)) page.value = value as Page
})
function closePanel(): void { void window.parallax.sidePanel.close() }
function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented && page.value !== 'settings') closePanel()
}
onMounted(() => document.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => {
  stopNavigate()
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div class="side-shell">
    <main class="side-main">
      <TaskPage v-if="page === 'task'"/>
      <TodoPage v-else-if="page === 'todos'"/>
      <MemoryPage v-else-if="page === 'memory'"/>
      <ArtifactPanel v-else-if="page === 'artifacts'"/>
      <VaultPanel v-else-if="page === 'vault'"/>
      <SettingsDialog v-else-if="page === 'settings'" embedded @close="closePanel"/>
    </main>
    <button v-if="page !== 'settings'" type="button" class="side-close" aria-label="关闭窗口" title="关闭窗口" @click="closePanel">×</button>
    <ToastViewport/>
  </div>
</template>

<style scoped>
.side-shell { position: relative; display: flex; flex-direction: column; width: 100%; height: 100vh; min-height: 0; overflow: hidden; background: var(--agent-bg); color: var(--ink); font-family: var(--font-ui); }
.side-main { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; }
.side-close { position: absolute; z-index: 10; right: 12px; bottom: 12px; width: 28px; height: 28px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--raised); color: var(--ink3); font-size: 20px; line-height: 1; }
.side-close:hover { background: var(--hover); color: var(--ink); }
</style>
