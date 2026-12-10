/*
 * photo 渲染层测试钩子（旁路）：App.vue 挂载时把**真实组件函数**注册进来，
 * 入口在测试模式（URL 带 parallax-test=1，由主进程测试模式注入）把它挂到
 * window.__parallaxPhotoTest，主进程测试桥经 webContents.executeJavaScript
 * 驱动（main/testing/bridge.ts 的 photo.call）。
 *
 * 生产模式（无标记）不挂载、不注册到 window，页面行为零变化；
 * 钩子返回值必须是可结构化克隆的普通对象（不传 Vue 响应式代理）。
 */

import type { PhotoCrop, PhotoEditState } from './editor'

/** 组件状态快照：断言用的可序列化投影。 */
export interface PhotoTestSnapshot {
  /** 图片已解码可用 */
  ready: boolean
  loadError: string
  fileName: string
  /** 当前交互模式：none / crop / mosaic */
  mode: string
  /** 当前编辑状态（含 crop / transform / mosaics / adjust） */
  state: PhotoEditState
  /** 剪裁草稿（满幅归一化空间；非剪裁模式为 null） */
  cropDraft: PhotoCrop | null
  /** 变换后满幅尺寸（原图像素） */
  fullWidth: number
  fullHeight: number
  /** 当前输出（裁后）尺寸 */
  outWidth: number
  outHeight: number
  /** 画布当前显示尺寸（CSS 像素；剪裁模式为满幅显示） */
  viewWidth: number
  viewHeight: number
  /** 画布显示宽高比（剪裁模式应等于满幅比例，用于钉死「剪裁时显示满幅」行为） */
  viewAspect: number
  dirty: boolean
}

/** 全尺寸渲染的像素统计：尺寸 + 左右/上下半区平均色（避免往外传整图数据）。 */
export interface PhotoRenderStats {
  width: number
  height: number
  leftAvg: { r: number; g: number; b: number }
  rightAvg: { r: number; g: number; b: number }
  topAvg: { r: number; g: number; b: number }
  bottomAvg: { r: number; g: number; b: number }
}

/**
 * 测试动作集：全部是 App.vue 的真实函数或其薄封装，
 * 不做平行实现——测到的就是用户点按钮走到的代码。
 */
export interface PhotoTestApi {
  snapshot(): PhotoTestSnapshot
  /** 全分辨率渲染当前状态并统计像素（颜色断言用） */
  renderStats(): PhotoRenderStats
  selectRatio(key: string): void
  applyCrop(): void
  cancelCrop(): void
  /** 直接设置剪裁草稿（满幅归一化空间；需在剪裁模式） */
  setDraft(crop: PhotoCrop): void
  /** 合成指针序列拖拽剪裁框手柄（走 CropOverlay 真实事件链；ddx/ddy 为归一化位移） */
  dragDraft(handle: string, ddx: number, ddy: number): void
  rotate(dir: 1 | 3): void
  flip(axis: 'h' | 'v'): void
  undo(): void
}

declare global {
  interface Window {
    __parallaxPhotoTest?: { invoke(action: string, args?: unknown[]): Promise<unknown> }
  }
}

let api: PhotoTestApi | null = null

/** App.vue 挂载时注册（模块级引用；是否暴露到 window 由测试标记决定）。 */
export function registerPhotoTestApi(instance: PhotoTestApi): void {
  api = instance
}

/** 页面入口调用：测试模式把钩子挂到 window 供测试桥驱动；非测试模式直接返回。 */
export function installPhotoTestBridge(): void {
  if (new URLSearchParams(window.location.search).get('parallax-test') !== '1') return
  window.__parallaxPhotoTest = {
    invoke(action: string, args: unknown[] = []): Promise<unknown> {
      if (!api) return Promise.reject(new Error('photo 测试 API 未注册（页面未挂载）'))
      const fn = (api as unknown as Record<string, unknown>)[action]
      if (typeof fn !== 'function') {
        return Promise.reject(new Error(`未知 photo 测试动作: ${action}`))
      }
      try {
        return Promise.resolve((fn as (...fnArgs: unknown[]) => unknown)(...args))
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
    },
  }
}
