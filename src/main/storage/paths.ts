import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { entityDirName, type SessionEntity } from '../../shared/session'

/**
 * 全局唯一数据根 `~/.parallax/`。
 * 测试模式经 `PARALLAX_TEST_HOME` 覆盖（见 main/testing），默认行为不变。
 */
export const PARALLAX_HOME = process.env.PARALLAX_TEST_HOME
  ? resolve(process.env.PARALLAX_TEST_HOME)
  : join(homedir(), '.parallax')

export const PARALLAX_PATHS = {
  home: PARALLAX_HOME,
  settingDir: join(PARALLAX_HOME, 'setting'),
  settingsFile: join(PARALLAX_HOME, 'setting', 'parallax_settings.json'),
  menuThemeFile: join(PARALLAX_HOME, 'setting', 'menu_theme.json'),
  startupAnimationFile: join(PARALLAX_HOME, 'setting', 'startup_animation.json'),
  menuLayoutFile: join(PARALLAX_HOME, 'setting', 'menu_layout.json'),
  uiSettingsFile: join(PARALLAX_HOME, 'setting', 'ui_settings.json'),
  panelRecentItemsFile: join(PARALLAX_HOME, 'setting', 'panel_recent_items.json'),
  personalityFile: join(PARALLAX_HOME, 'setting', 'personality.json'),
  /** 唯一会话根：agent / bot-<id>，每个实体下都是时间戳会话目录 */
  sessionsDir: join(PARALLAX_HOME, 'sessions'),
  /** 定时唤醒任务：跨重启保留，触发后立即标记已触发，避免重复执行 */
  scheduleFile: join(PARALLAX_HOME, 'schedule', 'schedule.json'),
  /** Bot 定义/规范/头像与持久 data 的根目录 */
  botsDir: join(PARALLAX_HOME, 'bots'),
  artifactsDir: join(PARALLAX_HOME, 'artifacts'),
  tmpDir: join(PARALLAX_HOME, 'tmp'),
  undoDir: join(PARALLAX_HOME, 'undo'),
  vaultFile: join(PARALLAX_HOME, 'parallax_vault.json'),
  todoDir: join(PARALLAX_HOME, 'todo'),
  todoFile: join(PARALLAX_HOME, 'todo', 'todos.json'),
  /** 长期记忆库（node:sqlite） */
  memoryDir: join(PARALLAX_HOME, 'memory'),
  memoryDbFile: join(PARALLAX_HOME, 'memory', 'memory.sqlite'),
  /** 受控浏览器实例（CDP 通道）：独立 profile，用户在其中登录一次即可长期复用 */
  browserDir: join(PARALLAX_HOME, 'browser'),
  browserProfileDir: join(PARALLAX_HOME, 'browser', 'profile'),
  legacyTodoFile: join(PARALLAX_HOME, 'parallax_todos.json'),
  /** 项目列表（名称/描述/地址），跨重启保留；Bot 的项目选择只存主进程内存 */
  projectFile: join(PARALLAX_HOME, 'project', 'projects.json'),
  /** 各项目的规范／记忆根目录：`projects/<projectId>/context.md` */
  projectsDir: join(PARALLAX_HOME, 'projects'),
  /** 命令创建的项目工作目录；测试时随数据根隔离。 */
  projectWorkspacesDir: join(process.env.PARALLAX_TEST_HOME ? PARALLAX_HOME : homedir(), 'ParallaxProjects'),
  /** token 用量累计（days[日期][模型]），见 storage/token-usage.ts */
  tokenUsageFile: join(PARALLAX_HOME, 'token-usage', 'token_usage.json'),
  logFile: join(PARALLAX_HOME, 'log', 'parallax.log'),
  rendererLogFile: join(PARALLAX_HOME, 'log', 'renderer.log'),
} as const

/*
 * 用户 Bot：`~/.parallax/bots/<id>/` 一个目录，定义/规范/头像与持久 data 同根。
 * 目录名即 id，加载时校验 ASCII slug，不接受任意路径拼接。
 */
export function userBotDir(botId: string): string {
  return join(PARALLAX_PATHS.botsDir, botId)
}
export function userBotDefinitionFile(botId: string): string {
  return join(userBotDir(botId), 'bot.json')
}
export function userBotToolsFile(botId: string): string {
  return join(userBotDir(botId), 'tools.js')
}
/** Bot 专属数据目录：与定义/规范同根，工具经 `ctx.bot.dataDir` 使用。 */
export function userBotDataDir(botId: string): string {
  return join(PARALLAX_PATHS.botsDir, botId, 'data')
}

/** Bot 用户补充规范：`~/.parallax/bots/<id>/rules.custom.md`。 */
export function botCustomRulesFile(botId: string): string {
  return join(PARALLAX_PATHS.botsDir, botId, 'rules.custom.md')
}

/** 项目规范／记忆文件：`~/.parallax/projects/<projectId>/context.md`。 */
export function projectContextFile(projectId: string): string {
  return join(PARALLAX_PATHS.projectsDir, projectId, 'context.md')
}

/*
 * 会话路径：一个实体目录下直接放时间戳会话目录，没有 current/history 包装。
 * 当前会话 id 由 session-store 保存在内存里。
 */
export function sessionEntityDir(entity: SessionEntity): string {
  return join(PARALLAX_PATHS.sessionsDir, entityDirName(entity))
}

export function sessionDir(entity: SessionEntity, sessionId: string): string {
  return join(sessionEntityDir(entity), sessionId)
}

export function sessionMetaFile(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'meta.json')
}

export function sessionConversationFile(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'conversation.json')
}

export function sessionRequestsFile(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'requests.jsonl')
}

export function sessionLogsFile(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'logs.jsonl')
}

export function sessionAttachmentsDir(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'attachments')
}

export function sessionFilesDir(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'files')
}

export function sessionScreenshotsDir(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'screenshots')
}

export function sessionTmpDir(entity: SessionEntity, sessionId: string): string {
  return join(sessionDir(entity, sessionId), 'tmp')
}
