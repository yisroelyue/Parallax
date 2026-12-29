import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import SidePanelApp from '@renderer/windows/side-panel/SidePanelApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

/** 资料卡：对话窗口内的 WebContentsView 子视图，独立渲染页面并与对话卡同窗同步移动。 */
async function boot(): Promise<void> {
  await initializeMenuTheme()
  createApp(SidePanelApp).mount('#app')
}

void boot()
