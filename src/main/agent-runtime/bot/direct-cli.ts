import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PARALLAX_PATHS } from '../../storage/paths.js'
import type { StoredMessage } from '../../../shared/chat.js'

/** 从会话原文读取实际执行快照，结束后不按附件重新推算。 */
export function cliRequestSnapshots(messages: StoredMessage[]) {
  return messages.flatMap(message => message.role === 'user'
    && typeof message.cliRequest?.cwd === 'string' && typeof message.cliRequest?.prompt === 'string'
    ? [{ ...message.cliRequest, turn: message.turn }]
    : [])
}

/** CLI 直连固定使用系统桌面；测试桌面随数据根隔离。 */
export async function directCliCwd(): Promise<string> {
  const address = process.env.PARALLAX_TEST_HOME
    ? join(PARALLAX_PATHS.home, 'Desktop')
    : (await import('electron')).app.getPath('desktop')
  const cwd = resolve(address)
  const info = await stat(cwd).catch(() => null)
  if (!info?.isDirectory()) throw new Error(`工作目录不存在或不是目录：${cwd}`)
  return cwd
}
