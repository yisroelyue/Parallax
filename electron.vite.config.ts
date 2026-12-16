import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

/**
 * 扫描 src/renderer/src/apps 下每个子目录的 index.html 作为渲染入口，
 * 新增子应用不再改本配置。构建输出保持目录结构（src/apps/<id>/index.html）。
 */
function appHtmlEntries(): Record<string, string> {
  const appsDir = resolve(__dirname, 'src/renderer/src/apps')
  const entries: Record<string, string> = {}
  if (!existsSync(appsDir)) return entries
  for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const html = resolve(appsDir, entry.name, 'index.html')
    if (existsSync(html)) entries[entry.name] = html
  }
  return entries
}

export default defineConfig({
  main: {
    // unpdf（含 pdf.js）打成内联 chunk：打包后不必依赖 asar 内的 ESM 动态加载
    plugins: [externalizeDepsPlugin({ exclude: ['unpdf'] })],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [vue()],
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
        '@assets': resolve(__dirname, 'assets'),
      },
    },
    build: {
      rollupOptions: {
        input: {
          summon: resolve(__dirname, 'src/renderer/summon.html'),
          sidePanel: resolve(__dirname, 'src/renderer/sidePanel.html'),
          notification: resolve(__dirname, 'src/renderer/notification.html'),
          notificationContent: resolve(__dirname, 'src/renderer/notificationContent.html'),
          ...appHtmlEntries(),
        },
      },
    },
  },
})
