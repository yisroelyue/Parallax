import { app, BrowserWindow, dialog, screen } from 'electron'
import { basename, join } from 'node:path'
import { ipcNamespaceArguments } from '../types'
import { isTestMode } from '../../testing/mode'

/** photo 应用 id（AppModule.id 与命名空间白名单共用这一份）。 */
export const PHOTO_APP_ID = 'photo'

/** photo 页面相对 renderer root 的路径：构建输出保持目录结构，dev/prod 共用。 */
export const PHOTO_PAGE = 'src/apps/photo/index.html'

/** photo 窗口尺寸：照片编辑需要大画布，主屏工作区居中。 */
const PHOTO_WIDTH = 1280
const PHOTO_HEIGHT = 820

/** 图片文件选择器的过滤配置（空态「打开图片」用）。 */
const IMAGE_FILTERS = [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg'] }]

/**
 * 创建一个 photo 窗口（一文件一窗口，不做复用）。
 * 无边框窗口（frame:false）：无系统标题栏与菜单栏，窗口控制由渲染层顶栏自绘
 * （拖动 / 最小化 / 最大化 / 关闭，走全局 window: 通道）；
 * 不走 MENU_MARGIN、不做失焦隐藏、不进 manager 的窗口表。
 */
export function createPhotoWindow(filePath?: string): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const window = new BrowserWindow({
    x: Math.round(area.x + (area.width - PHOTO_WIDTH) / 2),
    y: Math.round(area.y + (area.height - PHOTO_HEIGHT) / 2),
    width: PHOTO_WIDTH,
    height: PHOTO_HEIGHT,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    show: false,
    title: filePath ? basename(filePath) : '照片',
    icon: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'assets', 'photo.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // photo 窗口只授权自己的命名空间 + 全局通道前缀，看不到其它应用
      additionalArguments: ipcNamespaceArguments([PHOTO_APP_ID]),
    },
  })

  if (process.platform === 'win32') {
    window.setAppDetails({
      appId: 'com.parallax.agent.photo',
      appIconPath: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'assets', 'photo.ico'),
    })
  }

  // 无菜单栏（无边框下彻底移除，Alt 也不唤出）
  window.setMenu(null)

  loadPhotoPage(window, filePath)

  window.once('ready-to-show', () => window.show())
  return window
}

/** 把 photo 页面加载进窗口（带可选文件 query），创建窗口与空态打开共用。 */
function loadPhotoPage(window: BrowserWindow, filePath?: string): void {
  // 文件路径经 URL query 传给渲染层（编码由 query 机制处理，渲染层解码）；
  // 测试模式附加 parallax-test=1：渲染层据此暴露测试钩子（生产无标记零变化）
  const query: Record<string, string> = {
    ...(filePath ? { file: filePath } : {}),
    ...(isTestMode() ? { 'parallax-test': '1' } : {}),
  }
  if (process.env.ELECTRON_RENDERER_URL) {
    const search = new URLSearchParams(query).toString()
    void window.loadURL(
      `${process.env.ELECTRON_RENDERER_URL}/${PHOTO_PAGE}${search ? `?${search}` : ''}`,
    )
  } else {
    void window.loadFile(join(__dirname, `../renderer/${PHOTO_PAGE}`), { query })
  }
}

/** 空态「打开图片」按钮：单选图片，选中后在本窗口加载（空壳窗口就地转正）。 */
export async function pickAndLoadInWindow(window: BrowserWindow, hasUnsavedChanges = false): Promise<boolean> {
  const result = await dialog.showOpenDialog(window, {
    title: '打开图片',
    filters: IMAGE_FILTERS,
    properties: ['openFile'],
  })
  const [filePath] = result.filePaths
  if (!filePath) return false
  if (hasUnsavedChanges) {
    const confirmation = await dialog.showMessageBox(window, {
      type: 'warning',
      title: '未保存的修改',
      message: '当前图片有未保存的修改，确定打开另一张图片吗？',
      detail: '继续后，当前未保存的修改将丢失。',
      buttons: ['取消', '继续打开'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (confirmation.response !== 1) return false
  }
  loadPhotoPage(window, filePath)
  return true
}
