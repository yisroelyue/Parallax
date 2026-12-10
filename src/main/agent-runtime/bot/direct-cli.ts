import { stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { projectPanelSnapshot } from '../../services/projects.js'
import { PARALLAX_PATHS } from '../../storage/paths.js'
import type { StoredMessage } from '../../../shared/chat.js'

/** 从会话原文读取实际执行快照，结束后不按当前项目或附件重新推算。 */
export function cliRequestSnapshots(messages: StoredMessage[]) {
  return messages.flatMap(message => message.role === 'user'
    && typeof message.cliRequest?.cwd === 'string' && typeof message.cliRequest?.prompt === 'string'
    ? [{ ...message.cliRequest, turn: message.turn }]
    : [])
}

/** 每轮读取目标 Bot 自己选择的项目；测试桌面随数据根隔离。 */
export async function directCliCwd(botId: string): Promise<string> {
  const snapshot = await projectPanelSnapshot(botId)
  const project = snapshot.projects.find(item => item.id === snapshot.selectedProjectId)
  const address = project
    ? project.address.trim()
    : process.env.PARALLAX_TEST_HOME
      ? join(PARALLAX_PATHS.home, 'Desktop')
      : (await import('electron')).app.getPath('desktop')
  if (!isAbsolute(address)) throw new Error('当前项目地址必须是本地目录的绝对路径，请编辑项目地址或切换到无项目使用桌面')
  const cwd = resolve(address)
  const info = await stat(cwd).catch(() => null)
  if (!info?.isDirectory()) throw new Error(`工作目录不存在或不是目录：${cwd}`)
  return cwd
}
