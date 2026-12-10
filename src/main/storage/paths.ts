import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { entityDirName, type SessionEntity } from '../../shared/session'

/**
 * 全局唯一数据根 `~/.orbby/`。
 * 测试模式经 `ORBBY_TEST_HOME` 覆盖（见 main/testing），默认行为不变。
 */
export const ORBBY_HOME = process.env.ORBBY_TEST_HOME
  ? resolve(process.env.ORBBY_TEST_HOME)
  : join(homedir(), '.orbby')

export const ORBBY_PATHS = {
  home: ORBBY_HOME,
  settingDir: join(ORBBY_HOME, 'setting'),
  settingsFile: join(ORBBY_HOME, 'setting', 'orbby_settings.json'),
  menuThemeFile: join(ORBBY_HOME, 'setting', 'menu_theme.json'),
  startupAnimationFile: join(ORBBY_HOME, 'setting', 'startup_animation.json'),
  menuLayoutFile: join(ORBBY_HOME, 'setting', 'menu_layout.json'),
  uiSettingsFile: join(ORBBY_HOME, 'setting', 'ui_settings.json'),
  panelRecentItemsFile: join(ORBBY_HOME, 'setting', 'panel_recent_items.json'),
  personalityFile: join(ORBBY_HOME, 'setting', 'personality.json'),
  /** 唯一会话根：agent / bot-<id>，每个实体下都是时间戳会话目录 */
  sessionsDir: join(ORBBY_HOME, 'sessions'),
  /** 定时唤醒任务：跨重启保留，触发后立即标记已触发，避免重复执行 */
  scheduleFile: join(ORBBY_HOME, 'schedule', 'schedule.json'),
  /** Bot 定义/规范/头像与持久 data 的根目录 */
  botsDir: join(ORBBY_HOME, 'bots'),
  artifactsDir: join(ORBBY_HOME, 'artifacts'),
  tmpDir: join(ORBBY_HOME, 'tmp'),
  undoDir: join(ORBBY_HOME, 'undo'),
  vaultFile: join(ORBBY_HOME, 'orbby_vault.json'),
  todoDir: join(ORBBY_HOME, 'todo'),
  todoFile: join(ORBBY_HOME, 'todo', 'todos.json'),
  /** 长期记忆库（node:sqlite） */
  memoryDir: join(ORBBY_HOME, 'memory'),
  memoryDbFile: join(ORBBY_HOME, 'memory', 'memory.sqlite'),
  /** 受控浏览器实例（CDP 通道）：独立 profile，用户在其中登录一次即可长期复用 */
  browserDir: join(ORBBY_HOME, 'browser'),
  browserProfileDir: join(ORBBY_HOME, 'browser', 'profile'),
  legacyTodoFile: join(ORBBY_HOME, 'orbby_todos.json'),
  /** 项目列表（名称/描述/地址），跨重启保留；Bot 的项目选择只存主进程内存 */
  projectFile: join(ORBBY_HOME, 'project', 'projects.json'),
  /** 各项目的规范／记忆根目录：`projects/<projectId>/context.md` */
  projectsDir: join(ORBBY_HOME, 'projects'),
  /** 命令创建的项目工作目录；测试时随数据根隔离。 */
  projectWorkspacesDir: join(process.env.ORBBY_TEST_HOME ? ORBBY_HOME : homedir(), 'OrbbyProjects'),
  /** token 用量累计（days[日期][模型]），见 storage/token-usage.ts */
  tokenUsageFile: join(ORBBY_HOME, 'token-usage', 'token_usage.json'),
  logFile: join(ORBBY_HOME, 'log', 'orbby.log'),
  rendererLogFile: join(ORBBY_HOME, 'log', 'renderer.log'),
} as const

/*
 * 用户 Bot：`~/.orbby/bots/<id>/` 一个目录，定义/规范/头像与持久 data 同根。
 * 目录名即 id，加载时校验 ASCII slug，不接受任意路径拼接。
 */
export function userBotDir(botId: string): string {
  return join(ORBBY_PATHS.botsDir, botId)
}
export function userBotDefinitionFile(botId: string): string {
  return join(userBotDir(botId), 'bot.json')
}
export function userBotToolsFile(botId: string): string {
  return join(userBotDir(botId), 'tools.js')
}
/** Bot 专属数据目录：与定义/规范同根，工具经 `ctx.bot.dataDir` 使用。 */
export function userBotDataDir(botId: string): string {
  return join(ORBBY_PATHS.botsDir, botId, 'data')
}

/** Bot 用户补充规范：`~/.orbby/bots/<id>/rules.custom.md`。 */
export function botCustomRulesFile(botId: string): string {
  return join(ORBBY_PATHS.botsDir, botId, 'rules.custom.md')
}

/** 项目规范／记忆文件：`~/.orbby/projects/<projectId>/context.md`。 */
export function projectContextFile(projectId: string): string {
  return join(ORBBY_PATHS.projectsDir, projectId, 'context.md')
}

/*
 * 会话路径：一个实体目录下直接放时间戳会话目录，没有 current/history 包装。
 * 当前会话 id 由 session-store 保存在内存里。
 */
export function sessionEntityDir(entity: SessionEntity): string {
  return join(ORBBY_PATHS.sessionsDir, entityDirName(entity))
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
