import { BrowserWindow, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, extname, isAbsolute } from 'node:path'
import { IPC } from '../../../shared/channels'
import type { PhotoReadFileResult, PhotoWriteFileResult } from '../../../shared/types'
import { createPhotoWindow, pickAndLoadInWindow } from './window'

/** photo 可读图片大小上限：超过直接拒绝，防止超大文件灌爆渲染层（base64 传输约 1.37 倍）。 */
const MAX_FILE_BYTES = 32 * 1024 * 1024

/** 支持的后缀 → dataUrl MIME 映射（不在表内的后缀拒绝打开）。 */
const EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}

/**
 * 注册 photo:* 通道（whenReady 时由调度方经 registry 遍历调用，只调一次）。
 * 读图片转 dataUrl、写回/导出 base64 落盘、无参开窗（menu 应用入口）、
 * 空态选文件在本窗口加载。
 */
export function registerPhotoIpc(): void {
  ipcMain.handle(
    IPC.photoReadFile,
    async (_event, path: unknown): Promise<PhotoReadFileResult> => {
      if (typeof path !== 'string' || !path) return { ok: false, error: '缺少文件路径' }
      if (!isAbsolute(path)) return { ok: false, error: '仅支持绝对路径' }
      const mime = EXT_MIME[extname(path).toLowerCase()]
      if (!mime) return { ok: false, error: '不支持的图片格式' }
      try {
        const stat = await fs.stat(path)
        if (!stat.isFile()) return { ok: false, error: '目标不是普通文件' }
        if (stat.size > MAX_FILE_BYTES) {
          return {
            ok: false,
            error: `文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限，无法打开`,
          }
        }
        const buffer = await fs.readFile(path)
        return {
          ok: true,
          dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
          fileName: basename(path),
          byteSize: stat.size,
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  ipcMain.handle(
    IPC.photoWriteFile,
    async (_event, path: unknown, base64: unknown): Promise<PhotoWriteFileResult> => {
      if (typeof path !== 'string' || !path) return { ok: false, error: '缺少文件路径' }
      if (!isAbsolute(path)) return { ok: false, error: '仅支持绝对路径' }
      if (typeof base64 !== 'string' || !base64) return { ok: false, error: '缺少图片数据' }
      try {
        const buffer = Buffer.from(base64, 'base64')
        if (!buffer.length) return { ok: false, error: '图片数据无效' }
        await fs.writeFile(path, buffer)
        return { ok: true, path }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  // menu Bot·应用页入口：无参打开一个空 photo 窗口
  ipcMain.handle(IPC.photoLaunch, (): boolean => {
    createPhotoWindow()
    return true
  })

  // 空态「打开图片」按钮：在发起调用的窗口弹选择器，选中后就地加载
  ipcMain.handle(IPC.photoOpenFile, async (event, hasUnsavedChanges: unknown): Promise<boolean> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    return pickAndLoadInWindow(window, hasUnsavedChanges === true)
  })
}
