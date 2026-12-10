import type { BrowserWindow } from 'electron'
import { IPC } from '../../shared/channels'

/**
 * 子应用契约：一个目录一个自治应用，互不引用。
 * 可引用：renderer/src/components/、styles/、shared/、本文件；
 * 通道名一律 `<id>:<action>` 前缀。
 */

/** 应用启动意图（文件关联启动等场景由 argv 解析而来）。 */
export interface AppLaunchOptions {
  /** 要打开的文件绝对路径 */
  filePath?: string
}

/** electron-builder fileAssociations 声明，字段与 builder 保持兼容（打包配置手工同步）。 */
export interface AppFileAssociation {
  ext: string[] | string
  name: string
  description?: string
  /** Editor / Viewer / Shell / None；Viewer 表示只挂「打开方式」候选，不抢默认关联 */
  role?: 'Editor' | 'Viewer' | 'Shell' | 'None'
  /** 必须是 .ico（NSIS 不接受 PNG） */
  icon?: string
}

export interface AppModule {
  /** 应用 id：IPC 通道前缀、数据目录名（~/.parallax/<id>/） */
  id: string
  /** menu 左侧应用栏中显示的名称 */
  name: string
  createWindow(launch?: AppLaunchOptions): BrowserWindow
  /** 只注册自己命名空间（`<id>:`）下的通道，whenReady 时由调度方遍历调用 */
  registerIpc(): void
  /** argv 中是否含本应用的启动意图（文件关联启动），无则返回 null */
  matchLaunch(argv: string[]): AppLaunchOptions | null
  /** electron-builder fileAssociations 声明，供打包配置聚合 */
  fileAssociations?: AppFileAssociation[]
}

/**
 * 拼 preload 通用 invoke 的命名空间白名单启动参数：
 * 全局通道前缀（唯一来源 shared/channels.ts）+ 传入的应用 id。
 * app 窗口只注入自己的 id——应用之间互不可见，全局通道照常可用；
 * 全局窗口（manager.ts）注入全部已注册 id。
 */
export function ipcNamespaceArguments(appIds: string[]): string[] {
  const namespaces = new Set(Object.values(IPC).map((channel) => channel.split(':', 1)[0]))
  for (const id of appIds) namespaces.add(id)
  return [`--parallax-namespaces=${[...namespaces].join(',')}`]
}
