import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import NotificationContentApp from '@renderer/windows/notification/NotificationContentApp.vue'
import { initializeMenuTheme } from '@renderer/services/menu-theme'

async function boot(): Promise<void> {
  await initializeMenuTheme()
  createApp(NotificationContentApp).mount('#app')
}

void boot()
