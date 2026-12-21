import { globalShortcut } from 'electron'
import { IPC } from '../../shared/channels'
import { getWindow, toggleSidePanel, showSummon, toggleSummon } from '../windows/manager'
import { readClipboardAttachment } from './attachments'
import { logWarn } from './logs'

/**
 * 全局热键（Windows）。
 *
 * - `Ctrl+\``      展开／收起上方对话卡，输入条常驻
 * - `Win+\``       切换资料窗口显示与隐藏，保留上次页面
 * - `Shift+Ctrl+V` 剪贴板取附件：读到图片/文件就唤起卡片并推给输入框
 *
 * 注意：Shift+Ctrl+V 是系统级注册，按下时前台应用收不到该组合键。
 * 若与其他软件冲突可在 `HOTKEYS` 里移除。
 */

interface Hotkey {
  accelerator: string
  label: string
  handler: () => void
}

const HOTKEYS: Hotkey[] = [
  { accelerator: 'Control+`', label: 'summon', handler: toggleSummon },
  { accelerator: 'Super+`', label: 'side-panel', handler: toggleSidePanel },
  {
    accelerator: 'Control+Shift+V',
    label: 'clipboard-attachment',
    handler: () => {
      void readClipboardAttachment().then((result) => {
        // 没有可取的附件时静默，不打断当前操作
        if (!result) return
        const card = getWindow('conversation')
        if (card?.isFocused()) {
          card.webContents.send(IPC.attachmentsClipboardPush, result)
          return
        }
        showSummon()
        getWindow('summon')?.webContents.send(IPC.attachmentsClipboardPush, result)
      })
    },
  },
]

/** 必须在 app ready 之后调用。 */
export function registerGlobalShortcuts(): void {
  for (const hotkey of HOTKEYS) {
    // 被系统或其他应用占用时 register 返回 false，不抛异常
    if (globalShortcut.register(hotkey.accelerator, hotkey.handler)) continue
    logWarn(`[Parallax] 全局热键注册失败：${hotkey.accelerator} (${hotkey.label})`)
  }
}

export function unregisterGlobalShortcuts(): void {
  globalShortcut.unregisterAll()
}
