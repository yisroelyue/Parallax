import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import SidePanelApp from '@renderer/windows/side-panel/SidePanelApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

async function boot(): Promise<void> {
  await initializeMenuTheme()
  createApp(SidePanelApp).mount('#app')
}

void boot()
