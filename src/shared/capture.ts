/**
 * 隐藏采集窗口与主进程之间的命令/回执协议。
 * 帧差与取图都在采集页完成，这里只传指令与结果（图像以 JPEG data URL 字符串回传，避免二进制跨桥问题）。
 */

export interface CaptureBounds { x: number; y: number; width: number; height: number }

export type CaptureCommandBody =
  | { type: 'start'; sourceId: string; bounds: CaptureBounds }
  | { type: 'stop' }
  | { type: 'arm'; token: number; timeoutMs: number; point?: { x: number; y: number } }
  | { type: 'grab'; region: CaptureBounds; maxWidth: number }

export type CaptureCommand = CaptureCommandBody & { id: number }

export interface CaptureStartResult { frameWidth: number; frameHeight: number }

export interface CaptureGrabResult {
  /** 供落盘的 JPEG data URL（原始裁剪区域，质量 80） */
  file: string
  /** 缩放后的模型图 data URL（质量 65）；未缩放时省略，复用 file */
  image?: string
  /** 模型图/视觉图像素尺寸 */
  width: number
  height: number
}

export interface CaptureChangedEvent { token: number; changed: boolean; waitedMs: number }

export type CaptureReply =
  | { id: number; ok: true; value?: unknown }
  | { id: number; ok: false; error: string }
