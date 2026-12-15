import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import NotificationApp from '@renderer/windows/notification/NotificationApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

async function boot(): Promise<void> {
  await initializeMenuTheme()
  createApp(NotificationApp).mount('#app')
}

void boot()
