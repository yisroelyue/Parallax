import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { LogCategoryConfig } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'

/**
 * 运行日志：`~/.parallax/log/parallax.log`，格式 `[ISO] [LEVEL] message`，
 * 超过 2MB 轮转为 `.old`（与 Flutter `LogService` 一致）。
 *
 * 分类（system / llm）分别控制控制台与文件输出；设置保存后调用
 * `updateLogConfig` 同步。初始化前最多积压 200 行。
 */

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'

const MAX_SIZE = 2 * 1024 * 1024
const MAX_PENDING = 200

let initialized = false
let pending: string[] = []

let config: Record<string, LogCategoryConfig> = {
  system: { console: true, file: true },
  llm: { console: true, file: false },
}

export function updateLogConfig(next: Record<string, LogCategoryConfig>): void {
  config = { ...next }
}

function categoryConfig(category: string): LogCategoryConfig {
  return config[category] ?? { console: true, file: true }
}

function rotateIfNeeded(): void {
  try {
    if (!existsSync(PARALLAX_PATHS.logFile)) return
    if (statSync(PARALLAX_PATHS.logFile).size < MAX_SIZE) return
    const backup = `${PARALLAX_PATHS.logFile}.old`
    if (existsSync(backup)) rmSync(backup, { force: true })
    renameSync(PARALLAX_PATHS.logFile, backup)
  } catch {
    // 轮转失败不影响继续写入
  }
}

function writeLine(line: string): void {
  try {
    appendFileSync(PARALLAX_PATHS.logFile, `${line}\n`, 'utf8')
  } catch {
    // 静默失败，不阻塞主流程
  }
}

export function initLogging(): void {
  if (initialized) return
  initialized = true
  try {
    mkdirSync(dirname(PARALLAX_PATHS.logFile), { recursive: true })
    rotateIfNeeded()
    for (const line of pending) writeLine(line)
  } catch {
    // 日志服务本身不应导致崩溃
  }
  pending = []
}

function log(
  level: LogLevel,
  message: string,
  options: {
    category?: string
    fileOnly?: boolean
    consoleOnly?: boolean
  } = {},
): void {
  const category = options.category ?? 'system'
  const line = `[${new Date().toISOString()}] [${level}] ${message}`
  const cfg = categoryConfig(category)

  if (!options.fileOnly && cfg.console) {
    if (level === 'ERROR') console.error(line)
    else if (level === 'WARN') console.warn(line)
    else console.log(line)
  }

  if (options.consoleOnly || !cfg.file) return
  if (!initialized) {
    pending.push(line)
    if (pending.length > MAX_PENDING) pending.shift()
    return
  }
  writeLine(line)
}

export function logInfo(message: string, category = 'system'): void {
  log('INFO', message, { category })
}

export function logWarn(message: string, category = 'system'): void {
  log('WARN', message, { category })
}

export function logError(
  message: string,
  options: { exception?: unknown; stack?: string; category?: string } = {},
): void {
  let text = message
  if (options.exception !== undefined) text += ` | exception: ${String(options.exception)}`
  if (options.stack) text += `\n${options.stack}`
  log('ERROR', text, { category: options.category ?? 'system' })
}

/** 调试信息：仅控制台，不写入文件。 */
export function logDebug(message: string, category = 'system'): void {
  log('DEBUG', message, { category, consoleOnly: true })
}
