import { app, BrowserWindow, dialog, screen } from 'electron'
import { basename, join } from 'node:path'
import { ipcNamespaceArguments } from '../types'

/** viewer 应用 id（AppModule.id 与命名空间白名单共用这一份）。 */
export const VIEWER_APP_ID = 'viewer'

/** viewer 页面相对 renderer root 的路径：构建输出保持目录结构，dev/prod 共用。 */
const VIEWER_PAGE = 'src/apps/viewer/index.html'

/** viewer 默认占主屏工作区宽 40%、高 95%，居中显示。 */
const VIEWER_WIDTH_RATIO = 0.4
const VIEWER_HEIGHT_RATIO = 0.95

/** Markdown 文件选择器的过滤配置。 */
const MARKDOWN_FILTERS = [{ name: 'Markdown 文档', extensions: ['md', 'markdown'] }]

/**
 * 创建一个 viewer 窗口（一文件一窗口，不做复用）。
 * 与照片应用一致使用无边框窗口；不做失焦隐藏，不进 manager 的窗口表。
 */
export function createViewerWindow(filePath?: string): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.max(480, Math.round(area.width * VIEWER_WIDTH_RATIO))
  const height = Math.max(320, Math.round(area.height * VIEWER_HEIGHT_RATIO))
  const window = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    minWidth: 480,
    minHeight: 320,
    frame: false,
    show: false,
    title: filePath ? basename(filePath) : 'Markdown Viewer',
    icon: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'assets', 'viewer.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // viewer 窗口只授权自己的命名空间 + 全局通道前缀，看不到其它应用
      additionalArguments: ipcNamespaceArguments([VIEWER_APP_ID]),
    },
  })

  if (process.platform === 'win32') {
    window.setAppDetails({
      appId: 'com.parallax.agent.viewer',
      appIconPath: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'assets', 'viewer.ico'),
    })
  }

  // 文件操作与窗口控制统一由渲染层顶栏提供。
  window.setMenu(null)

  loadViewerPage(window, filePath)

  window.once('ready-to-show', () => window.show())
  return window
}

/** 把 viewer 页面加载进窗口（带可选文件 query），创建窗口与空态打开共用。 */
function loadViewerPage(window: BrowserWindow, filePath?: string): void {
  // 文件路径经 URL query 传给渲染层（编码由 query 机制处理，渲染层解码）
  if (process.env.ELECTRON_RENDERER_URL) {
    const query = filePath ? `?file=${encodeURIComponent(filePath)}` : ''
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${VIEWER_PAGE}${query}`)
  } else {
    void window.loadFile(join(__dirname, `../renderer/${VIEWER_PAGE}`), {
      ...(filePath ? { query: { file: filePath } } : {}),
    })
  }
}

/** 空态「打开文件」按钮：单选 Markdown，选中后在本窗口加载（空壳窗口就地转正）。 */
export async function pickAndLoadInWindow(window: BrowserWindow): Promise<void> {
  const result = await dialog.showOpenDialog(window, {
    title: '打开 Markdown 文档',
    filters: MARKDOWN_FILTERS,
    properties: ['openFile'],
  })
  const [filePath] = result.filePaths
  if (filePath) loadViewerPage(window, filePath)
}
