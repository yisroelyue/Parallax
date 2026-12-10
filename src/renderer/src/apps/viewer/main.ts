import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import ViewerApp from './App.vue'

/** 启动参数从主进程注入的 ?file= 读取（URLSearchParams 自动解码）。 */
const filePath = new URLSearchParams(window.location.search).get('file')

/**
 * viewer 窗口入口：先读菜单主题再挂载，避免首帧浅/深色闪变。
 * 默认深色（对齐现有窗口观感）。
 */
async function boot(): Promise<void> {
  let dark = true
  try {
    dark = (await window.parallax.prefs.getMenuTheme()) === 'dark'
  } catch {
    // preload 未就绪（如浏览器直开）时保持默认深色
  }
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  createApp(ViewerApp, { filePath }).mount('#app')
}

void boot()
