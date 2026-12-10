import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { AppModule } from '../types'
import { registerPhotoIpc } from './ipc'
import { createPhotoWindow, PHOTO_APP_ID } from './window'

/** 可识别的图片后缀（大小写不敏感），与 ipc.ts 的 EXT_MIME 保持一致。 */
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif|svg)$/i

/**
 * photo 应用：简单照片处理（剪裁、旋转翻转、马赛克、对比度色温、格式转换导出）。
 * 双击图片文件关联启动，一文件一窗口，menu 不弹。
 */
export const photoApp: AppModule = {
  id: PHOTO_APP_ID,
  name: '照片处理',
  createWindow(launch) {
    return createPhotoWindow(launch?.filePath)
  },
  registerIpc: registerPhotoIpc,
  /**
   * argv 匹配规则（dev/prod 通用）：忽略开关与 electron 自身路径，
   * 只接受「绝对路径 && 后缀匹配 && 存在」的首个命中。
   */
  matchLaunch(argv) {
    for (const arg of argv) {
      if (arg.startsWith('-')) continue
      if (!isAbsolute(arg) || !IMAGE_EXT.test(arg)) continue
      if (!existsSync(arg)) continue
      return { filePath: arg }
    }
    return null
  },
  fileAssociations: [
    {
      ext: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg'],
      name: '图片',
      role: 'Editor',
      icon: 'assets/photo.ico',
    },
  ],
}
