import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import MenuApp from '@renderer/windows/menu/MenuApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

/** 独立对话窗口复用聊天组件和主题。 */
async function boot(): Promise<void> {
  try {
    await initializeMenuTheme()
  } catch {
    // preload 未就绪时保持默认深色
  }
  createApp(MenuApp, { conversationWindow: true }).mount('#app')
}

void boot()
