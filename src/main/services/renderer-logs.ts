import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { RendererLogEntry, RendererLogLevel } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'

const MAX_MESSAGE_LENGTH = 2000
const MAX_DETAILS_LENGTH = 12_000
const VALID_LEVELS = new Set<RendererLogLevel>(['INFO', 'WARN', 'ERROR'])

/** 将渲染进程诊断信息写入独立的 ~/.parallax/log/renderer.log。 */
export function writeRendererLog(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const entry = value as Partial<RendererLogEntry>
  if (
    !entry.level || !VALID_LEVELS.has(entry.level) ||
    typeof entry.scope !== 'string' || typeof entry.message !== 'string'
  ) return

  const scope = entry.scope.replace(/[^\w.-]/g, '').slice(0, 40) || 'renderer'
  const message = entry.message.slice(0, MAX_MESSAGE_LENGTH).replace(/[\r\n]+/g, ' ')
  let details = ''
  if (entry.details && typeof entry.details === 'object') {
    try {
      const serialized = JSON.stringify(entry.details)
      if (serialized) details = ` ${serialized.slice(0, MAX_DETAILS_LENGTH)}`
    } catch {
      details = ' {"details":"无法序列化"}'
    }
  }

  const line = `[${new Date().toISOString()}] [${entry.level}] [renderer:${scope}] ${message}${details}\n`
  try {
    mkdirSync(dirname(PARALLAX_PATHS.rendererLogFile), { recursive: true })
    appendFileSync(PARALLAX_PATHS.rendererLogFile, line, 'utf8')
  } catch (error) {
    console.error('[RendererLog] 写入 renderer.log 失败', error)
  }
}
