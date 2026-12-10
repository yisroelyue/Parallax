import { BrowserWindow, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { IPC } from '../../../shared/channels'
import type { ViewerReadFileResult, ViewerWriteFileResult } from '../../../shared/types'
import { createViewerWindow, pickAndLoadInWindow } from './window'

/** viewer 只读文件大小上限：超过直接拒绝，防止把超大文件灌进渲染层。 */
const MAX_FILE_BYTES = 5 * 1024 * 1024

/**
 * 注册 viewer:* 通道（whenReady 时由调度方经 registry 遍历调用，只调一次）。
 * 读文件（strip BOM）、写回保存（UTF-8 无 BOM）、无参开窗（menu 应用入口）、
 * 空态选文件在本窗口加载。
 */
export function registerViewerIpc(): void {
  ipcMain.handle(
    IPC.viewerReadFile,
    async (_event, path: unknown): Promise<ViewerReadFileResult> => {
      if (typeof path !== 'string' || !path) return { ok: false, error: '缺少文件路径' }
      if (!isAbsolute(path)) return { ok: false, error: '仅支持绝对路径' }
      try {
        const stat = await fs.stat(path)
        if (!stat.isFile()) return { ok: false, error: '目标不是普通文件' }
        if (stat.size > MAX_FILE_BYTES) {
          return {
            ok: false,
            error: `文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限，无法打开`,
          }
        }
        // 仅按 UTF-8 读，读后 strip BOM 头
        const raw = await fs.readFile(path, 'utf8')
        const content = raw.startsWith('﻿') ? raw.slice(1) : raw
        return { ok: true, content, fileName: basename(path) }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  ipcMain.handle(
    IPC.viewerWriteFile,
    async (_event, path: unknown, content: unknown): Promise<ViewerWriteFileResult> => {
      if (typeof path !== 'string' || !path) return { ok: false, error: '缺少文件路径' }
      if (!isAbsolute(path)) return { ok: false, error: '仅支持绝对路径' }
      if (typeof content !== 'string') return { ok: false, error: '内容格式错误' }
      try {
        const stat = await fs.stat(path)
        if (!stat.isFile()) return { ok: false, error: '目标不是普通文件' }
        // 读取时已 strip BOM，写回即 UTF-8 无 BOM
        await fs.writeFile(path, content, 'utf8')
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  // menu Bot·应用页入口：无参打开一个空 viewer 窗口
  ipcMain.handle(IPC.viewerLaunch, (): boolean => {
    createViewerWindow()
    return true
  })

  // 空态「打开文件」按钮：在发起调用的窗口弹选择器，选中后就地加载
  ipcMain.handle(IPC.viewerOpenFile, async (event): Promise<boolean> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    await pickAndLoadInWindow(window)
    return true
  })
}
