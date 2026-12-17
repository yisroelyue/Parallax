import { arch, release, type, version } from 'node:os'
import { join } from 'node:path'
import { PARALLAX_PATHS } from '../../storage/paths.js'

/** 系统桌面路径只由宿主提供，测试时使用隔离数据根，不猜测用户目录。 */
export async function systemDesktopPath(): Promise<string> {
  if (process.env.PARALLAX_TEST_HOME) return join(PARALLAX_PATHS.home, 'Desktop')
  return (await import('electron')).app.getPath('desktop')
}

/** 主 Agent 与普通 Bot 共用的稳定信息块，不执行命令或探测依赖。 */
export async function buildSystemInfoBlock(): Promise<string> {
  return [
    '系统信息（由宿主提供，直接使用，无需通过命令再次查询）：',
    `- 系统版本：${type()} / ${version()} / ${release()}`,
    `- 系统架构：${arch()}`,
    `- 桌面地址：${await systemDesktopPath()}`,
    `- 命令环境：${process.platform === 'win32' ? 'PowerShell；环境变量使用 $env:变量名，不使用 CMD 的 %变量名%' : 'bash'}`,
  ].join('\n')
}
