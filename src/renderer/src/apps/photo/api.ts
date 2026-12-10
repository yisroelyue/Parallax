import { IPC } from '@shared/channels'
import type { PhotoReadFileResult, PhotoWriteFileResult } from '@shared/types'

/** photo 渲染层类型化 IPC 客户端：统一走通用 invoke（photo: 命名空间）。 */

export function readFile(path: string): Promise<PhotoReadFileResult> {
  return window.parallax.invoke(IPC.photoReadFile, path) as Promise<PhotoReadFileResult>
}

/** 保存 / 导出：base64 图片数据写回磁盘。 */
export function writeFile(path: string, base64: string): Promise<PhotoWriteFileResult> {
  return window.parallax.invoke(IPC.photoWriteFile, path, base64) as Promise<PhotoWriteFileResult>
}

/** 当前窗口打开或替换图片；有未保存修改时由主进程在选定文件后确认。 */
export function openFile(hasUnsavedChanges = false): Promise<boolean> {
  return window.parallax.invoke(IPC.photoOpenFile, hasUnsavedChanges) as Promise<boolean>
}

/* 窗口控制（全局 window: 通道，无边框窗口顶栏自绘按钮用）。 */

export function minimizeWindow(): Promise<void> {
  return window.parallax.invoke(IPC.windowMinimize) as Promise<void>
}

export function toggleMaximizeWindow(): Promise<void> {
  return window.parallax.invoke(IPC.windowToggleMaximize) as Promise<void>
}

export function closeWindow(): Promise<void> {
  return window.parallax.invoke(IPC.windowClose) as Promise<void>
}
