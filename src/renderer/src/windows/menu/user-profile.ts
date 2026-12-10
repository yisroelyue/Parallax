/**
 * 用户资料（昵称/头像）：AppSettings 两个字段的渲染层只读镜像。
 *
 * MenuApp 启动时喂一次初始值，之后复用现有 settings 变更广播同步；
 * 消息气泡等组件直接读 state，避免每条消息各拉一次设置。
 * 不做本地编辑入口——唯一写路径是设置弹窗保存后的落盘广播。
 */

import { reactive } from 'vue'
import type { AppSettings } from '@shared/types'

export interface UserProfileState {
  /** 昵称，空串时展示层回退「user」 */
  name: string
  /** 头像 data URL，空串时展示层回退内置占位图 */
  avatar: string
}

export const userProfile = reactive<UserProfileState>({ name: '', avatar: '' })

/** 把设置快照同步进镜像（启动加载与 onSettingsChanged 广播共用）。 */
export function applyUserProfile(settings: AppSettings): void {
  userProfile.name = settings.userName
  userProfile.avatar = settings.userAvatar
}
