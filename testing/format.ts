/**
 * 输出格式化：终端即时反馈与 report.md 共用同一套渲染函数，保证两边口径
 * 一致（终端说「文件不存在」，报告不会说别的）。
 *
 * 终端风格约定：
 * - 非 TTY（AI 代理经管道读取）时去掉 ANSI 颜色，保持逐行纯文本，
 *   不使用 `\r` 覆盖刷新（会污染管道的读取结果）；
 * - 失败详情原样复用 AssertionFailure.detail（已含期望/实际）。
 */

import type { AgentServerMessage } from '../src/shared/agent-protocol'
import type { AssertionFailure } from './assertions'

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text ?? ''
  } catch {
    return String(value)
  }
}

/** 单行摘要：字符串原样，其他 JSON 序列化后截断。 */
export function brief(value: unknown, limit = 160): string {
  const text = typeof value === 'string' ? value : safeStringify(value)
  if (!text) return ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** 压成单行并截断（消息、回复预览用）。 */
export function oneLine(text: string, limit = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

/** 工具参数里最有信息量的那个字段（比整段 JSON 好读）。 */
export function toolArgBrief(args: unknown): string {
  if (args === null || typeof args !== 'object') return typeof args === 'string' ? args : ''
  const record = args as Record<string, unknown>
  for (const key of [
    'path',
    'file_path',
    'filename',
    'command',
    'pattern',
    'query',
    'skill',
    'url',
    'name',
  ]) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return brief(record, 80)
}

/** 事件时间线单行摘要。 */
export function eventLine(event: AgentServerMessage): string {
  switch (event.type) {
    case 'agent.token':
    case 'llm.token':
      return `+${String((event.payload?.text as string | undefined)?.length ?? 0)} 字符`
    case 'tool.start':
      return `${String(event.payload?.name ?? '?')} ${brief(event.payload?.details ?? event.payload?.arguments)}`
    case 'tool.result':
      return `${String(event.payload?.name ?? '?')} → ${brief(event.payload?.details ?? event.payload?.output)}`
    case 'tool.error':
      return `${String(event.payload?.name ?? '?')} 错误: ${brief(event.payload?.message)}`
    case 'agent.done':
      return `回复完成（${String(String(event.payload?.content ?? '').length)} 字符）`
    case 'agent.error':
      return `code=${event.error?.code ?? '?'} ${event.error?.message ?? ''}`
    case 'session.question':
    case 'user.question':
      return brief(event.payload?.questions, 240)
    case 'session.changed':
      return String(event.payload?.status ?? event.payload?.entity ?? '')
    case 'session.message': {
      const message = event.payload?.message as { role?: unknown; content?: unknown } | undefined
      return `${String(message?.role ?? '?')} ${brief(message?.content, 120)}`
    }
    case 'session.cleared':
      return `新会话 ${String(event.payload?.sessionId ?? '')}`
    case 'session.log': {
      const entry = event.payload?.entry as { kind?: unknown; message?: unknown } | undefined
      return `${String(entry?.kind ?? '?')} ${brief(entry?.message, 120)}`
    }
    default:
      return brief(event.payload)
  }
}

export function formatTimeline(events: AgentServerMessage[]): string {
  if (events.length === 0) return '（无事件）'
  return events.map((event) => `- ${event.type.padEnd(14)} ${eventLine(event)}`).join('\n')
}

/** 把断言失败渲染成多行（首行带 ✗，续行缩进）。 */
export function formatFailures(failures: AssertionFailure[], indent = ''): string[] {
  return failures.flatMap((failure) => {
    const [first, ...rest] = failure.detail.split('\n')
    return [
      `${indent}✗ ${first}`,
      ...rest.map((line) => `${indent}  ${line}`),
    ]
  })
}
