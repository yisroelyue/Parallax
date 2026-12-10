import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import MenuApp from '@renderer/windows/menu/MenuApp.vue'
import logoUrl from '@assets/logo.svg'

// 构建后的资源名带 hash，统一交给 Vite 解析。
document.querySelectorAll<HTMLImageElement>('.startup-logo').forEach((logo) => {
  logo.src = logoUrl
})

/**
 * 菜单窗口入口：先读取菜单主题再挂载，避免首帧浅/深色闪变。
 * 默认深色（对齐 Flutter 旧版观感），设置弹窗保存后立即切换。
 */
async function boot(): Promise<void> {
  let dark = true
  let animation: 'pulse' | 'tiles' | 'type' | 'progress' = 'progress'
  try {
    const [theme, selectedAnimation] = await Promise.all([
      window.parallax.prefs.getMenuTheme(),
      window.parallax.prefs.getStartupAnimation(),
    ])
    dark = theme === 'dark'
    animation = selectedAnimation
  } catch {
    // preload 未就绪时保持默认深色
  }
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  const splash = document.getElementById('startup-screen')
  if (splash) splash.dataset.animation = animation
  await new Promise<void>((resolve) => setTimeout(resolve, 1500))
  createApp(MenuApp).mount('#app')
  if (!splash) return
  requestAnimationFrame(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      splash.remove()
      return
    }
    if (animation === 'type') document.getElementById('app')?.classList.add('startup-page-rise')
    splash.addEventListener('animationend', (event) => {
      if (event.target === splash) splash.remove()
    })
    splash.classList.add('startup-screen--leaving')
  })
}

void boot()
