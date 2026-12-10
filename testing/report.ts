/**
 * 报告生成：result.jsonl（机器可读，每 case 一行）+ report.md（AI / 人可读，
 * 失败节自包含排障上下文：事件时间线、工具表、断言失败详情、日志切片、judge 理由）。
 *
 * 自包含是迭代闭环的命脉：外部 AI 代理只读 report.md 就能定位问题，
 * 不需要访问应用数据目录。
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentServerMessage } from '../src/shared/agent-protocol'
import type { AssertionFailure } from './assertions'
import { formatTimeline } from './format'
import type { JudgeVerdict } from './judge'

export type CaseVerdict = 'pass' | 'fail' | 'env-fail'

export interface StepResult {
  index: number
  /** 用户消息（或命令摘要） */
  message: string
  durationMs: number
  failures: AssertionFailure[]
  judge?: JudgeVerdict
  /** 本步 assistant 可见文本（token 拼接） */
  assistantText: string
  /** 本步事件时间线（终版在写报告时格式化） */
  events: AgentServerMessage[]
}

export interface CaseResult {
  name: string
  description?: string
  verdict: CaseVerdict
  durationMs: number
  retried: boolean
  envError?: string
  /** 本 case 的 Agent 会话 ID（固定单对话） */
  sessionId?: string
  steps: StepResult[]
  /** 全 case 工具调用名序列 */
  toolCalls: string[]
  /** 主进程日志/对话事件切片（失败或 env-fail 时采集） */
  logTail?: string
}

export interface RunSummary {
  startedAt: string
  dataHome: string
  appVersion: string
  total: number
  passed: number
  failed: number
  envFailed: number
  durationMs: number
}

function failuresBlock(failures: AssertionFailure[]): string {
  if (failures.length === 0) return ''
  return failures.map((failure) => `- [${failure.kind}] ${failure.detail}`).join('\n')
}

export async function writeReports(
  reportDir: string,
  summary: RunSummary,
  cases: CaseResult[],
): Promise<{ jsonlPath: string; markdownPath: string }> {
  // ———— result.jsonl：每 case 一行 ————
  const jsonlPath = join(reportDir, 'result.jsonl')
  const jsonl = cases
    .map((item) =>
      JSON.stringify({
        name: item.name,
        verdict: item.verdict,
        durationMs: item.durationMs,
        retried: item.retried,
        envError: item.envError,
        tools: item.toolCalls,
        failedSteps: item.steps
          .filter((step) => step.failures.length > 0 || step.judge?.pass === false)
          .map((step) => step.index),
      }),
    )
    .join('\n')
  await writeFile(jsonlPath, `${jsonl}\n`, 'utf8')

  // ———— report.md ————
  const lines: string[] = []
  lines.push(`# Parallax 自动化测试报告`)
  lines.push('')
  lines.push(`- 运行时间：${summary.startedAt}`)
  lines.push(`- 应用版本：${summary.appVersion}`)
  lines.push(`- 隔离数据根：${summary.dataHome}`)
  lines.push(`- 总耗时：${(summary.durationMs / 1000).toFixed(1)}s`)
  lines.push('')
  lines.push(`| 用例 | 结果 | 耗时 | 工具调用 | 重试 |`)
  lines.push(`|---|---|---|---|---|`)
  for (const item of cases) {
    const badge =
      item.verdict === 'pass' ? '✅ 通过' : item.verdict === 'env-fail' ? '⚡ 环境失败' : '❌ 失败'
    lines.push(
      `| ${item.name} | ${badge} | ${(item.durationMs / 1000).toFixed(1)}s | ${item.toolCalls.length} | ${item.retried ? '是' : '否'} |`,
    )
  }
  lines.push('')

  for (const item of cases) {
    lines.push(`---`)
    lines.push('')
    lines.push(`## ${item.name} — ${item.verdict === 'pass' ? '通过' : item.verdict === 'env-fail' ? '环境失败' : '失败'}`)
    if (item.description) lines.push('')
    if (item.description) lines.push(`> ${item.description}`)
    lines.push('')
    if (item.envError) {
      lines.push(`**环境错误**：${item.envError}`)
      lines.push('')
    }
    if (item.toolCalls.length > 0) {
      lines.push(`**工具调用序列**：${item.toolCalls.join(' → ')}`)
      lines.push('')
    }
    for (const step of item.steps) {
      lines.push(`### 步骤 ${step.index + 1}`)
      lines.push('')
      lines.push('**输入**：')
      lines.push('')
      lines.push('```')
      lines.push(step.message)
      lines.push('```')
      lines.push('')
      const stepFailures = failuresBlock(step.failures)
      if (stepFailures) {
        lines.push(`**断言失败**：`)
        lines.push('')
        lines.push(stepFailures)
        lines.push('')
      }
      if (step.judge) {
        lines.push(
          `**AI 判定**：${step.judge.pass ? '✅ 通过' : '❌ 不通过'} — ${step.judge.reason}`,
        )
        lines.push(`> 证据：${step.judge.evidence}`)
        lines.push('')
      }
      lines.push(`**Agent 回复**：`)
      lines.push('')
      lines.push('```')
      lines.push(step.assistantText.slice(0, 4000) || '（空）')
      lines.push('```')
      lines.push('')
      lines.push(`**事件时间线**（${step.durationMs}ms）：`)
      lines.push('')
      lines.push('```')
      lines.push(formatTimeline(step.events))
      lines.push('```')
      lines.push('')
    }
    if (item.logTail) {
      lines.push(`**日志尾部切片**：`)
      lines.push('')
      lines.push('```')
      lines.push(item.logTail.slice(-4000))
      lines.push('```')
      lines.push('')
    }
  }

  const markdownPath = join(reportDir, 'report.md')
  await writeFile(markdownPath, `${lines.join('\n')}\n`, 'utf8')
  return { jsonlPath, markdownPath }
}
