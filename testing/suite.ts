/**
 * 测试套件执行（cli.ts 在 PARALLAX_TEST_HOME 就位后动态加载）：
 * 启动应用 → 握手与凭据注入 → 逐 case 执行（即时输出）→ 日志切片
 * → 目录语义化重命名 → 报告与退出码。
 *
 * 运行目录命名：跑完后从临时名 `run-<ISO>` 重命名为
 * `<本地YYYYMMDD-HHmmss>__<范围>__p<通过>-f<失败>-e<环境失败>`，
 * 例如 `20261109-161508__all__p3-f0-e0`、`20261109-162001__filter-write__p1-f0-e0`，
 * 便于从目录名直接判断哪次运行、跑了什么、结果如何。
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { CliArgs } from './cli'
import { appEntryPath } from './bootstrap'
import { createReporter } from './reporter'
import { collectLogTail, loadCases, runCase, type LlmEnv, type RunnerOptions } from './runner'
import { writeReports, type CaseResult, type RunSummary } from './report'
import { finalizeRunDir, pruneOldRuns, RUN_DIR_PATTERN, scopeFromArgs } from './runs'
import { TestTransport, TransportError } from './transport'

export interface SuiteOptions {
  args: CliArgs
  llm: LlmEnv
  projectRoot: string
  reportRoot: string
  runDir: string
  dataHome: string
  userDataDir: string
}

/** 最近一次运行中非 pass 的用例名（`--failed` 用）。 */
async function loadFailedNames(reportRoot: string, currentRunDir: string): Promise<Set<string>> {
  let entries: string[]
  try {
    entries = await readdir(reportRoot)
  } catch {
    return new Set()
  }
  const runs: Array<{ name: string; mtime: number }> = []
  for (const name of entries) {
    if (!RUN_DIR_PATTERN.test(name)) continue
    const full = join(reportRoot, name)
    if (resolve(full) === resolve(currentRunDir)) continue
    try {
      runs.push({ name, mtime: (await stat(full)).mtimeMs })
    } catch {
      // 并发删除等情况忽略
    }
  }
  runs.sort((a, b) => b.mtime - a.mtime)
  for (const item of runs) {
    const jsonlPath = join(reportRoot, item.name, 'result.jsonl')
    if (!existsSync(jsonlPath)) continue
    try {
      const failed = new Set<string>()
      for (const line of (await readFile(jsonlPath, 'utf8')).split(/\r?\n/)) {
        if (!line.trim()) continue
        const record = JSON.parse(line) as { name?: string; verdict?: string }
        if (record.name && record.verdict !== 'pass') failed.add(record.name)
      }
      return failed
    } catch {
      // 该次结果损坏，继续看更早一次
    }
  }
  return new Set()
}

function replayCommand(testCaseName: string): string {
  return `npm run test:e2e:nobuild -- --filter ${testCaseName}`
}

export async function runSuite(options: SuiteOptions): Promise<number> {
  const { args, llm, projectRoot, reportRoot, runDir, dataHome, userDataDir } = options

  const appEntry = appEntryPath(projectRoot)
  if (!existsSync(appEntry)) {
    console.error(`应用主进程入口不存在: ${appEntry}\n请先执行 npm run build`)
    return 2
  }
  await pruneOldRuns(reportRoot)

  const startedAt = new Date()
  const runMs = Date.now()
  const reporter = createReporter({
    silent: args.json,
    quiet: args.quiet,
    verbose: args.verbose,
  })
  /** json 模式下所有人类可读输出都静默，只留最后一行 JSON。 */
  const log = (line = ''): void => {
    if (!args.json) process.stdout.write(`${line}\n`)
  }

  // ———— 用例选择（不需要启动 app：没有匹配/失败用例时零开销）————
  const runnerOptions: RunnerOptions = {
    casesDir: join(projectRoot, 'testing', 'cases'),
    fixturesDir: join(projectRoot, 'testing', 'fixtures'),
    runDir,
    filter: args.filter,
    smokeOnly: args.smoke,
    llm,
    stallMs: args.stallMs,
    onProgress: reporter.onProgress,
  }
  let cases = await loadCases(runnerOptions)

  if (args.failed) {
    const failedNames = await loadFailedNames(reportRoot, runDir)
    if (failedNames.size === 0) {
      log('最近一次运行没有失败用例（或没有历史运行），无需重跑。')
      return 0
    }
    cases = cases.filter((item) => failedNames.has(item.name))
    if (cases.length === 0) {
      log(`上次失败的用例不在当前选择范围内：${[...failedNames].join(', ')}`)
      return 0
    }
  }

  if (cases.length === 0) {
    console.error('没有匹配的用例')
    return 2
  }

  // ———— 启动应用 ————
  let transport: TestTransport
  try {
    transport = await TestTransport.launch({ appEntry, dataHome, userDataDir })
  } catch (error) {
    const message = error instanceof TransportError ? error.message : String(error)
    console.error(`应用启动失败: ${message}`)
    return 2
  }

  try {
    // ———— 握手与凭据注入 ————
    const hello = await transport.hello()
    const expectedHome = resolve(dataHome)
    if (hello.dataHome !== expectedHome) {
      console.error(`数据根未隔离: app=${hello.dataHome} 期望=${expectedHome}`)
      await transport.quit().catch(() => transport.kill())
      return 2
    }
    await transport.command({ cmd: 'settings.provision', llm })

    log(`运行 ${cases.length} 个用例（数据根: ${hello.dataHome}）`)

    // ———— 逐 case 执行（失败详情当场打印）————
    const results: CaseResult[] = []
    for (let index = 0; index < cases.length; index++) {
      const testCase = cases[index]
      reporter.caseStart(testCase.name, index, cases.length, testCase.fixture)
      const result = await runCase(transport, testCase, runnerOptions)
      if (result.verdict !== 'pass') {
        result.logTail = await collectLogTail(transport)
      }
      results.push(result)
      reporter.caseEnd(result, replayCommand(testCase.name))
      if (args.bail && result.verdict !== 'pass') {
        log(`  （--bail：跳过剩余 ${cases.length - index - 1} 个用例）`)
        break
      }
    }

    // ———— 收尾 ————
    await transport.quit()

    const summary: RunSummary = {
      startedAt: startedAt.toISOString(),
      dataHome: hello.dataHome,
      appVersion: hello.appVersion,
      total: results.length,
      passed: results.filter((item) => item.verdict === 'pass').length,
      failed: results.filter((item) => item.verdict === 'fail').length,
      envFailed: results.filter((item) => item.verdict === 'env-fail').length,
      durationMs: Date.now() - runMs,
    }
    // 目录语义化：跑完结果已知，重命名后再把报告写进最终目录
    const finalDir = await finalizeRunDir(runDir, {
      startedAt,
      scope: scopeFromArgs(args),
      verdicts: `p${summary.passed}-f${summary.failed}-e${summary.envFailed}`,
    })
    summary.dataHome = join(finalDir, 'home')
    const { markdownPath } = await writeReports(finalDir, summary, results)

    if (args.json) {
      const payload = {
        verdict:
          summary.failed > 0 ? 'fail' : summary.envFailed > 0 ? 'env-fail' : 'pass',
        passed: summary.passed,
        failed: summary.failed,
        envFailed: summary.envFailed,
        durationMs: summary.durationMs,
        runDir: finalDir,
        report: markdownPath,
        failedCases: results
          .filter((item) => item.verdict !== 'pass')
          .map((item) => ({
            name: item.name,
            verdict: item.verdict,
            failures: item.steps.flatMap((step) => step.failures.map((failure) => failure.detail)),
            judge: item.steps
              .filter((step) => step.judge?.pass === false)
              .map((step) => step.judge?.reason),
            envError: item.envError,
            replay: replayCommand(item.name),
          })),
      }
      process.stdout.write(`${JSON.stringify(payload)}\n`)
    } else {
      reporter.summary(results, summary.durationMs)
      process.stdout.write(`\n运行目录: ${finalDir}\n报告: ${markdownPath}\n`)
    }

    if (summary.failed > 0) return 1
    if (summary.envFailed > 0) return 2
    return 0
  } catch (error) {
    transport.kill()
    console.error(`运行中断: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}
