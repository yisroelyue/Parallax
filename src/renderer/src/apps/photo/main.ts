import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import PhotoApp from './App.vue'
import { installPhotoTestBridge } from './testing'

/** 启动参数从主进程注入的 ?file= 读取（URLSearchParams 自动解码）。 */
const filePath = new URLSearchParams(window.location.search).get('file')

/**
 * photo 窗口入口：固定深色主题（照片处理场景，不跟随菜单主题，
 * 与 design/photo.html 设计图「仅深色」一致）。
 */
document.documentElement.dataset.theme = 'dark'
// 测试模式（?parallax-test=1）暴露测试钩子，非测试模式无副作用
installPhotoTestBridge()
createApp(PhotoApp, { filePath }).mount('#app')
