import type { RendererLogEntry } from '../../../shared/types'

/** 将 renderer 诊断日志异步交给主进程写入 renderer.log。 */
export function writeRendererLog(entry: RendererLogEntry): void {
  void window.parallax.writeRendererLog(entry).catch((error: unknown) => {
    console.error('[RendererLog] 无法提交渲染日志', error)
  })
}
