import { app } from 'electron'
import { mkdir, rm } from 'node:fs/promises'
import { registerIpcHandlers } from './ipc'
import { initLogging, logWarn, updateLogConfig } from './services/logs'
import { ensureAgentStarted, stopRuntime } from './services/agent-host'
import { initializeNotifications } from './services/notifications'
import { loadSettings } from './services/settings'
import { loadConversationPosition } from './services/preferences'
import {
  registerGlobalShortcuts,
  unregisterGlobalShortcuts,
} from './services/shortcuts'
import {
  createSummonWindow,
  markAppQuitting,
  showSummon,
  prepareSidePanel,
  prepareConversationPosition,
} from './windows/manager'
import { APP_REGISTRY } from './apps/registry'
import type { AppModule, AppLaunchOptions } from './apps/types'
import { PARALLAX_HOME, PARALLAX_PATHS } from './storage/paths'
import { isTestMode, testingUserDataDir } from './testing/mode'
import { createTestingBridge } from './testing/bridge'

// 所有窗口与分区会话统一关闭拼写检查，包含后续创建的子应用窗口。
app.on('session-created', (session) => {
  session.setSpellCheckerEnabled(false)
})

// 测试模式旁路：userData 隔离连带绕过单实例锁（锁基于 userData），
// 测试实例可与真实运行实例共存；非测试模式零行为变化。
if (isTestMode()) {
  app.setPath('userData', testingUserDataDir(PARALLAX_HOME))
}

/** 遍历注册表匹配启动意图（文件关联启动），命中返回应用与启动参数。 */
function matchAppLaunch(
  argv: string[],
): { module: AppModule; options: AppLaunchOptions } | null {
  for (const module of APP_REGISTRY) {
    const options = module.matchLaunch(argv)
    if (options) return { module, options }
  }
  return null
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
// 开发版使用独立应用标识，避免 Windows 把开发窗口关联到已安装版的旧任务栏快捷方式。
app.setAppUserModelId(app.isPackaged ? 'com.parallax.agent' : 'com.parallax.agent.dev')

// Windows：避免 Chromium 把隐藏/被遮挡的窗口判定为不可见而停止出帧，
// 否则再次 show() 时会先闪一帧空白。必须在 app ready 之前设置。
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    // 双击关联文件（App 已运行）走这里，同样过 matchLaunch 分发
    const launch = matchAppLaunch(argv)
    if (launch) {
      launch.module.createWindow(launch.options)
      return
    }
    // 再次启动应用视为「唤出助手」：浮出底部卡片，不弹完整主窗
    showSummon()
  })

  app.whenReady().then(async () => {
    initLogging()
    // 持有单实例锁后、开放 IPC 与启动 Agent 前清空全局临时目录。
    try {
      await rm(PARALLAX_PATHS.tmpDir, { recursive: true, force: true })
      await mkdir(PARALLAX_PATHS.tmpDir, { recursive: true })
    } catch (error) {
      logWarn(`启动时清空临时目录失败：${String(error)}`)
    }
    void loadSettings().then((settings) => {
      updateLogConfig(settings.logCategories)
      if (!isTestMode()) prepareSidePanel(settings.sidePanelSide)
    })
    // 对话窗首次创建前恢复上次位置菜单的选择。
    prepareConversationPosition(await loadConversationPosition())

    registerIpcHandlers()
    if (!isTestMode()) void initializeNotifications()
    for (const module of APP_REGISTRY) module.registerIpc()

    const launch = matchAppLaunch(process.argv)
    if (launch) {
      // 文件关联启动：打开应用窗口；卡片仍在后台预创建，热键随时可唤起
      launch.module.createWindow(launch.options)
    }
    // 常驻卡片提前加载，按 Ctrl+` 时无需等渲染进程启动；测试模式不额外开渲染进程
    if (!isTestMode()) createSummonWindow()

    // 测试模式跳过全局热键注册：避免与真实运行实例抢占系统级组合键
    if (!isTestMode()) registerGlobalShortcuts()

    void ensureAgentStarted().finally(() => {
      // runtime 启动流程结束后装配 stdio 测试桥（仅测试模式；ready 由桥在
      // 状态 running 时发出。失败时桥照常装配，harness 能看到 bridge.log 而非干等）
      if (isTestMode()) createTestingBridge().start()
    })

    // 托盘在阶段 6 接入；开发时直接显示卡片便于验证，
    // 打包版保持隐藏，靠全局热键呼出。
    if (!launch && !isTestMode() && process.env.ELECTRON_RENDERER_URL) showSummon()

    app.on('activate', () => {
      showSummon()
    })
  })

  // 托盘常驻：所有窗口关闭后不退出进程
  app.on('window-all-closed', () => {
    // 有意留空
  })

  let runtimeStoppedForQuit = false
  app.on('before-quit', (event) => {
    markAppQuitting()
    if (runtimeStoppedForQuit) return
    event.preventDefault()
    runtimeStoppedForQuit = true
    // 常驻 CLI 必须先回收，防止退出后留下后台进程。
    void stopRuntime().finally(() => app.quit())
  })

  app.on('will-quit', () => {
    unregisterGlobalShortcuts()
  })
}
