import { IPC } from '@shared/channels'
import type { ViewerReadFileResult, ViewerWriteFileResult } from '@shared/types'

/** viewer 渲染层类型化 IPC 客户端：统一走通用 invoke（viewer: 命名空间）。 */

export function readFile(path: string): Promise<ViewerReadFileResult> {
  return window.parallax.invoke(IPC.viewerReadFile, path) as Promise<ViewerReadFileResult>
}

/** 编辑模式 Ctrl+S 保存：把编辑中的全文写回原文件。 */
export function writeFile(path: string, content: string): Promise<ViewerWriteFileResult> {
  return window.parallax.invoke(
    IPC.viewerWriteFile,
    path,
    content,
  ) as Promise<ViewerWriteFileResult>
}
