import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import type { SidePanelState } from '@shared/summon'
import MenuApp from '@renderer/windows/menu/MenuApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

/** 独立对话窗口复用聊天组件和主题。 */
async function boot(): Promise<void> {
  try {
    await initializeMenuTheme()
  } catch {
    // preload 未就绪时保持默认深色
  }
  // 首次渲染前取回资料卡状态，避免窗口宽高与卡片定位在第一帧错位。
  let initialSidePanelState: SidePanelState | null = null
  try {
    initialSidePanelState = await window.parallax.sidePanel.getState()
  } catch {
    // 取不到时使用组件默认值
  }
  createApp(MenuApp, { initialSidePanelState }).mount('#app')
}

void boot()
