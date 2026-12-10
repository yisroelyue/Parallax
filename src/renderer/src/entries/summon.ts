import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import MenuApp from '@renderer/windows/menu/MenuApp.vue'

/**
 * 唤出卡入口：不做启动动画，读完主题立即挂载。
 * 卡片与主界面共用 MenuApp，靠 `data-card` 收起完整窗口的外壳。
 */
async function boot(): Promise<void> {
  try {
    const theme = await window.parallax.prefs.getMenuTheme()
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'
  } catch {
    // preload 未就绪时保持默认深色
  }
  createApp(MenuApp).mount('#app')
}

void boot()
