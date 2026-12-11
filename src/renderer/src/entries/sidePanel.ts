import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import SidePanelApp from '@renderer/windows/side-panel/SidePanelApp.vue'

async function boot(): Promise<void> {
  createApp(SidePanelApp).mount('#app')
  try {
    document.documentElement.dataset.theme = await window.parallax.prefs.getMenuTheme()
  } catch {
    document.documentElement.dataset.theme = 'dark'
  }
}

void boot()
