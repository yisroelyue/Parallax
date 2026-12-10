import type { BrowserStatus } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'
import { DEFAULT_CDP_PORT, findBrowserExecutable, launchBrowser, portAvailable, surfaceBrowser } from '../agent-runtime/tools/browser/cdp'

/**
 * 受控浏览器（CDP 通道）的宿主入口。
 *
 * 只负责「查询状态」与「启动或复用」；真正的 CDP 会话在 Bot 任务里由
 * `agent-runtime/tools/browser-tools.ts` 建立，两者共用同一个调试端口与 profile。
 * 日常浏览器无法在中途开启调试端口，所以这里只管理 Parallax 自己的实例。
 */
export async function getBrowserStatus(): Promise<BrowserStatus> {
  return {
    port: DEFAULT_CDP_PORT,
    running: await portAvailable(DEFAULT_CDP_PORT),
    executable: findBrowserExecutable() ?? null,
    profileDir: PARALLAX_PATHS.browserProfileDir,
  }
}

/** 启动或复用受控浏览器；已经在跑时把窗口唤到前台。失败不抛异常，把原因放进 status.error。 */
export async function openBrowser(): Promise<BrowserStatus> {
  try {
    const running = await portAvailable(DEFAULT_CDP_PORT)
    await launchBrowser(DEFAULT_CDP_PORT)
    if (running) surfaceBrowser()
    return await getBrowserStatus()
  } catch (error) {
    return {
      ...(await getBrowserStatus()),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
