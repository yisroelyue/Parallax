/**
 * 终端即时反馈：把 runner 的进度事件渲染成逐行输出（不用 \r 覆盖，保证
 * 管道读取干净）。失败详情直接内联，不再需要跑完再去开 report.md。
 *
 * 信息层次：
 *   ▶ 用例名 (fixture)
 *     [1/2] 消息摘要
 *         → write hello.txt
 *     ✓ 3.2s
 *     ✗ 5.1s
 *       ✗ 文件不存在: hello.txt
 *     ↻ 复跑命令
 *
 * `report.md` 仍是证据归档（完整事件时间线、回复全文、日志切片），
 * 本模块只负责「当场就能看懂」的部分。
 */

import { formatDuration, formatFailures, oneLine } from './format'
import type { CaseResult } from './report'
import type { RunnerProgressEvent } from './runner'

export interface ReporterOptions {
  /** 完全静默（`--json` 时用，保证 stdout 只有一行 JSON） */
  silent?: boolean
  /** 只输出失败与汇总 */
  quiet?: boolean
  /** 额外输出成功步骤的回复预览与工具结果 */
  verbose?: boolean
  /** 覆盖颜色检测（缺省按 stdout.isTTY） */
  color?: boolean
}

export interface Reporter {
  onProgress(event: RunnerProgressEvent): void
  caseStart(name: string, index: number, total: number, fixture?: string): void
  caseEnd(result: CaseResult, replayCommand?: string): void
  summary(results: CaseResult[], durationMs: number): void
}

type ColorName = 'green' | 'red' | 'yellow' | 'cyan' | 'dim'
const ANSI: Record<ColorName, number> = {
  green: 32,
  red: 31,
  yellow: 33,
  cyan: 36,
  dim: 2,
}

export function createReporter(options: ReporterOptions = {}): Reporter {
  const useColor = options.color ?? Boolean(process.stdout.isTTY)
  const paint = (name: ColorName, text: string): string =>
    useColor ? `\x1b[${ANSI[name]}m${text}\x1b[0m` : text
  const write = (line = ''): void => {
    if (options.silent) return
    process.stdout.write(`${line}\n`)
  }

  return {
    onProgress(event: RunnerProgressEvent): void {
      switch (event.type) {
        case 'step.start':
          if (options.quiet) return
          write(
            `  ${paint('dim', `[${event.stepIndex + 1}/${event.totalSteps}]`)} ${oneLine(event.message, 100)}`,
          )
          return

        case 'tool.start':
          if (options.quiet) return
          write(`      ${paint('dim', '→')} ${event.name}${event.args ? ` ${oneLine(event.args, 80)}` : ''}`)
          return

        case 'tool.end':
          if (options.quiet) return
          if (!event.ok) write(`      ${paint('red', '✗')} ${event.name}: ${event.detail ?? '工具执行失败'}`)
          else if (options.verbose) write(`      ${paint('dim', '✓')} ${event.name}`)
          return

        case 'step.judge':
          if (event.verdict.pass) {
            if (!options.quiet) write(`      ${paint('dim', 'judge')} ${paint('green', '✓')}`)
          } else {
            write(`      ${paint('red', '✗')} judge: ${event.verdict.reason}`)
          }
          return

        case 'step.end': {
          const result = event.result
          const failed = result.failures.length > 0
          if (failed) {
            write(`  ${paint('red', '✗')} ${formatDuration(result.durationMs)}`)
            for (const line of formatFailures(result.failures, '      ')) write(line)
          } else if (!options.quiet) {
            write(`  ${paint('green', '✓')} ${formatDuration(result.durationMs)}`)
            if (options.verbose) {
              const reply = oneLine(result.assistantText, 100)
              if (reply) write(`      ${paint('dim', `回复 ${reply}`)}`)
            }
          }
          return
        }

        case 'case.retry':
          write(
            `  ${paint('yellow', '↻')} 环境失败，重试第 ${event.attempt} 次：${oneLine(event.error, 100)}`,
          )
          return
      }
    },

    caseStart(name, index, total, fixture): void {
      if (options.quiet) return
      const counter = paint('dim', `(${index + 1}/${total})`)
      const suffix = fixture ? paint('dim', ` fixture: ${fixture}`) : ''
      write(`${paint('cyan', '▶')} ${name} ${counter}${suffix}`)
    },

    caseEnd(result, replayCommand): void {
      if (result.verdict === 'pass') return
      if (result.verdict === 'env-fail') {
        write(`  ${paint('yellow', '⚡')} 环境失败：${oneLine(result.envError ?? '未知原因', 160)}`)
      }
      if (replayCommand) write(`  ${paint('dim', `↻ ${replayCommand}`)}`)
    },

    summary(results, durationMs): void {
      const passed = results.filter((item) => item.verdict === 'pass').length
      const failed = results.filter((item) => item.verdict === 'fail').length
      const envFailed = results.filter((item) => item.verdict === 'env-fail').length
      write()
      write(
        `结果 ${paint('green', `${passed} 通过`)} / ${paint(failed > 0 ? 'red' : 'dim', `${failed} 失败`)} / ` +
          `${paint(envFailed > 0 ? 'yellow' : 'dim', `${envFailed} 环境失败`)} · ${formatDuration(durationMs)}`,
      )
      for (const item of results) {
        if (item.verdict === 'pass') continue
        const firstFailure = item.steps.flatMap((step) => step.failures)[0]
        const judgeFailure = item.steps.find((step) => step.judge?.pass === false)
        const reason = item.envError
          ? `环境失败: ${oneLine(item.envError, 120)}`
          : firstFailure
            ? oneLine(firstFailure.detail, 120)
            : judgeFailure
              ? `judge: ${oneLine(judgeFailure.judge?.reason ?? '', 120)}`
              : '未记录原因'
        write(`  ${paint('red', '✗')} ${item.name} — ${reason}`)
      }
    },
  }
}
