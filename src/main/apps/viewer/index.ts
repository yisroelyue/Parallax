import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { AppModule } from '../types'
import { registerViewerIpc } from './ipc'
import { createViewerWindow, VIEWER_APP_ID } from './window'

/** 可识别的 Markdown 后缀（大小写不敏感）。 */
const MARKDOWN_EXT = /\.(md|markdown)$/i

/**
 * viewer 应用：只读 Markdown 查看器。
 * 双击 .md/.markdown 文件关联启动，一文件一窗口，menu 不弹。
 */
export const viewerApp: AppModule = {
  id: VIEWER_APP_ID,
  name: 'Markdown Viewer',
  createWindow(launch) {
    return createViewerWindow(launch?.filePath)
  },
  registerIpc: registerViewerIpc,
  /**
   * argv 匹配规则（dev/prod 通用）：忽略开关与 electron 自身路径，
   * 只接受「绝对路径 && 后缀匹配 && 存在」的首个命中。
   */
  matchLaunch(argv) {
    for (const arg of argv) {
      if (arg.startsWith('-')) continue
      if (!isAbsolute(arg) || !MARKDOWN_EXT.test(arg)) continue
      if (!existsSync(arg)) continue
      return { filePath: arg }
    }
    return null
  },
  fileAssociations: [
    {
      ext: ['md', 'markdown'],
      name: 'Markdown 文档',
      role: 'Viewer',
      icon: 'assets/viewer.ico',
    },
  ],
}
