/**
 * 即席测试（quick）：一条命令测一个点，不需要写用例文件。
 *
 *   npm run t -- '读取${caseDir}/notes.txt 告诉我秘密数字' --fixture empty-project
 *   npm run t -- '在${caseDir}/hello.txt创建文件' --fixture empty-project -t write -f "hello.txt:contains=Parallax 测试成功"
 *
 * 定位：探针，不是回归。确认行为后用 `--save <name>` 固化成 testing/cases/
 * 下的 YAML，再进全量回归。
 *
 * 与 suite 共用同一套装备：隔离目录（bootstrap）、传输层（transport）、
 * 单 case 执行（runner.runCaseOnce）、断言（runner → assertions）、judge、
 * 终端输出（reporter）。本文件只做参数解析、用例目录准备与结论输出。
 */

import { existsSync } from 'node:fs'
import { cp, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import type { FileExpect, StepExpect } from './assertions'
import { appEntryPath, createRunContext, mergeIntoDataHome, readLlmCredential } from './bootstrap'
import { oneLine } from './format'
import { createReporter } from './reporter'
import type { CaseResult, RunSummary } from './report'
import { finalizeRunDir, pruneOldRuns, sanitizeSegment } from './runs'
import type { RunnerOptions, StepDef, TestCaseDef } from './runner'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..')

const USAGE = `用法: npm run t -- "<消息>" [选项]

选项:
      --fixture <name>     使用 testing/fixtures/<name> 创建一次性用例目录
  -d, --dir <path>         复制任意目录作为一次性用例目录
      --data <path>        目录内容合并进隔离数据根（可重复，如 ~/.parallax/bots）
  -t, --tools <a,b>        工具调用子序列断言（作用于最后一步）
  -f, --file <spec>        文件断言，可重复: path:exists | path:contains=文本 | path:equals=文本 | path:matches=正则
  -j, --judge <标准>       自然语言软判定（作用于最后一步）
      --answer <文本>      自动回答 ask_user 提问（只能配一条消息）
      --send <消息>        追加一条消息（多轮）
      --save <name>        固化为 testing/cases/<name>.yaml
      --force              覆盖同名用例
      --timeout <秒>       每步等待终态超时（默认 180）
      --stall <秒>         停滞判定阈值（默认 90）
      --retry <n>          环境失败重试次数（默认 0）
      --report-dir <dir>   报告根（默认 testing/report）
      --json               输出一行结构化 JSON
      --verbose            输出成功步骤的回复预览
      --quiet              只输出失败与结论
  -h, --help               显示本帮助

示例:
  npm run t -- '读取\${caseDir}/notes.txt 告诉我秘密数字' --fixture empty-project
  npm run t -- '在\${caseDir}/hello.txt创建文件' --fixture empty-project -t write -f "hello.txt:contains=Parallax 测试成功"
  npm run t -- "创建 todo：买牛奶" --send "再建一个：写周报" -j "回复应确认两条待办"
`

interface QuickOptions {
  messages: string[]
  fixture?: string
  dir?: string
  /** 合并进隔离数据根的数据目录（绝对路径） */
  data?: string[]
  tools?: string[]
  files: Array<{ path: string; expect: FileExpect }>
  judge?: string
  answer?: string
  save?: string
  force?: boolean
  json: boolean
  verbose: boolean
  quiet: boolean
  timeoutMs: number
  stallMs?: number
  retry: number
  reportDir?: string
}

function fail(message: string): never {
  console.error(message)
  console.error('')
  console.error(USAGE)
  process.exit(2)
}

function parseFileSpec(spec: string): { path: string; expect: FileExpect } {
  // 贪婪匹配定位最后一个 `:kind=`，兼容路径里出现冒号的场景
  const match = /^(.*):(contains|equals|matches|exists)(?:=(.*))?$/s.exec(spec)
  if (!match) {
    fail(`无法解析文件断言: ${spec}\n格式: path:exists | path:contains=文本 | path:equals=文本 | path:matches=正则`)
  }
  const [, path, kind, value] = match
  if (!path) fail(`文件断言缺少路径: ${spec}`)
  if (kind === 'exists') return { path, expect: { exists: true } }
  return { path, expect: { [kind]: value ?? '' } as FileExpect }
}

function parseQuickArgs(argv: string[]): QuickOptions {
  const options: QuickOptions = {
    messages: [],
    files: [],
    json: false,
    verbose: false,
    quiet: false,
    timeoutMs: 180_000,
    retry: 0,
  }
  const next = (index: number, label: string): string => {
    const value = argv[index]
    if (value === undefined) fail(`${label} 缺少参数值`)
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    switch (arg) {
      case '-h':
      case '--help':
        console.log(USAGE)
        process.exit(0)
      case '--fixture':
        options.fixture = next(++index, arg)
        break
      case '-d':
      case '--dir':
        options.dir = resolve(next(++index, arg))
        break
      case '--data': {
        const value = resolve(next(++index, arg))
        if (!existsSync(value)) fail(`--data 目录不存在: ${value}`)
        ;(options.data ??= []).push(value)
        break
      }
      case '-t':
      case '--tools':
        options.tools = next(++index, arg)
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        break
      case '-f':
      case '--file':
        options.files.push(parseFileSpec(next(++index, arg)))
        break
      case '-j':
      case '--judge':
        options.judge = next(++index, arg)
        break
      case '--answer':
        options.answer = next(++index, arg)
        break
      case '--send':
        options.messages.push(next(++index, arg))
        break
      case '--save':
        options.save = next(++index, arg)
        break
      case '--force':
        options.force = true
        break
      case '--json':
        options.json = true
        break
      case '--verbose':
        options.verbose = true
        break
      case '--quiet':
        options.quiet = true
        break
      case '--timeout': {
        const seconds = Number(next(++index, arg))
        if (!Number.isFinite(seconds) || seconds <= 0) fail('--timeout 需要正数秒数')
        options.timeoutMs = Math.round(seconds * 1000)
        break
      }
      case '--stall': {
        const seconds = Number(next(++index, arg))
        if (!Number.isFinite(seconds) || seconds <= 0) fail('--stall 需要正数秒数')
        options.stallMs = Math.round(seconds * 1000)
        break
      }
      case '--retry': {
        const count = Number(next(++index, arg))
        if (!Number.isInteger(count) || count < 0) fail('--retry 需要非负整数')
        options.retry = count
        break
      }
      case '--report-dir':
        options.reportDir = next(++index, arg)
        break
      default:
        if (arg.startsWith('-')) fail(`未知参数: ${arg}`)
        options.messages.push(arg)
    }
  }
  if (options.messages.length === 0) fail('缺少消息内容')
  if (options.answer && options.messages.length !== 1) {
    fail('--answer 只能配一条消息（assistant 提问后自动回答）')
  }
  if (options.save && options.dir) {
    fail('--dir 的目录无法固化进 YAML；请先把目录放到 testing/fixtures/ 下，再用 --fixture')
  }
  if (options.save && !/^[\w.-]+$/.test(options.save)) {
    fail('--save 的名字只能包含字母、数字、下划线、点和短横线')
  }
  return options
}

/** 用例目录复制时跳过的重目录（避免 -d . 时把构建产物和报告拖进去）。 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'release', 'dist', '.idea', '.vscode', '.cache'])

function createCopyFilter(sourceRoot: string): (source: string) => boolean {
  return (source: string): boolean => {
    if (SKIP_DIRS.has(basename(source))) return false
    const rel = relative(sourceRoot, source).split(sep).join('/')
    if (rel === 'testing/report' || rel.startsWith('testing/report/')) return false
    return true
  }
}

function buildSteps(options: QuickOptions): StepDef[] {
  const expect: StepExpect = {}
  if (options.tools?.length) expect.tools = options.tools
  if (options.files.length > 0) {
    expect.files = Object.fromEntries(options.files.map((item) => [item.path, item.expect]))
  }
  const hasExpect = Object.keys(expect).length > 0

  if (options.answer) {
    return [
      {
        send: { type: 'chat.start', payload: { message: options.messages[0] } },
        expect: { question: true },
      },
      {
        send: {
          type: 'user.answer',
          payload: { questionId: '${questionId}', answers: [[options.answer]] },
        },
        ...(hasExpect ? { expect } : {}),
        ...(options.judge ? { judge: options.judge } : {}),
      },
    ]
  }

  return options.messages.map((message, index) => {
    const isLast = index === options.messages.length - 1
    return {
      send: { type: 'chat.start', payload: { message } },
      ...(isLast && hasExpect ? { expect } : {}),
      ...(isLast && options.judge ? { judge: options.judge } : {}),
    }
  })
}

/** 把本次即席测试固化成 YAML 用例（runner 注入的字段不落盘）。 */
async function saveCaseFile(
  options: QuickOptions,
  steps: StepDef[],
  casesDir: string,
): Promise<string> {
  const name = options.save!
  const file = join(casesDir, `${name}.yaml`)
  if (existsSync(file) && !options.force) {
    throw new Error(`用例已存在: ${file}（加 --force 覆盖）`)
  }
  const doc = {
    name,
    description: oneLine(options.messages.join(' / '), 100),
    ...(options.fixture ? { fixture: options.fixture } : {}),
    // 项目内的 data 固化成相对路径；项目外（如用户目录）保持绝对路径，
    // 提交进 git 前应换成 testing/data/ 下的模板
    ...(options.data?.length
      ? {
          data: options.data.map((path) => {
            const rel = relative(PROJECT_ROOT, path)
            return rel && !rel.startsWith('..') ? rel : path
          }),
        }
      : {}),
    timeoutMs: options.timeoutMs,
    steps: steps.map((step) => ({
      // 即席测试只会构造 send 步骤；command 步骤属 YAML 用例能力
      send: { type: step.send!.type, payload: step.send!.payload },
      ...(step.expect ? { expect: step.expect } : {}),
      ...(step.judge ? { judge: step.judge } : {}),
    })),
  }
  await writeFile(file, stringify(doc), 'utf8')
  return file
}

async function main(): Promise<number> {
  const options = parseQuickArgs(process.argv.slice(2))
  const llm = readLlmCredential()

  const appEntry = appEntryPath(PROJECT_ROOT)
  if (!existsSync(appEntry)) {
    console.error(`未找到构建产物: ${appEntry}\n请先执行 npm run build（之后可用 npm run t）`)
    return 2
  }

  const context = await createRunContext({
    projectRoot: PROJECT_ROOT,
    reportDir: options.reportDir,
  })
  await pruneOldRuns(context.reportRoot)
  // 用户数据（如用户 Bot）必须在应用进程启动读取前就位
  if (options.data?.length) {
    await mergeIntoDataHome(context.dataHome, options.data)
  }

  // 业务模块必须在 PARALLAX_TEST_HOME 就位后加载（paths.ts 在 import 时求值数据根）
  const [{ TestTransport, TransportError }, runner, report] = await Promise.all([
    import('./transport'),
    import('./runner'),
    import('./report'),
  ])

  const reporter = createReporter({
    silent: options.json,
    quiet: options.quiet,
    verbose: options.verbose,
  })
  const log = (line = ''): void => {
    if (!options.json) process.stdout.write(`${line}\n`)
  }

  // ———— 一次性用例目录 ————
  let sourceDir: string | null = null
  let fixtureLabel: string | undefined
  if (options.fixture) {
    sourceDir = join(PROJECT_ROOT, 'testing', 'fixtures', options.fixture)
    fixtureLabel = options.fixture
    if (!existsSync(sourceDir)) {
      console.error(`fixture 不存在: ${sourceDir}`)
      return 2
    }
  } else if (options.dir) {
    sourceDir = options.dir
    fixtureLabel = basename(options.dir)
    if (!existsSync(sourceDir)) {
      console.error(`目录不存在: ${sourceDir}`)
      return 2
    }
  }
  const caseDir = sourceDir ? join(context.runDir, 'case-dirs', 'quick') : null
  if (sourceDir && caseDir) {
    await cp(sourceDir, caseDir, { recursive: true, filter: createCopyFilter(sourceDir) })
  }

  const steps = buildSteps(options)
  const testCase: TestCaseDef = {
    name: options.save ?? 'quick',
    timeoutMs: options.timeoutMs,
    steps,
  }
  const runnerOptions: RunnerOptions = {
    casesDir: join(PROJECT_ROOT, 'testing', 'cases'),
    fixturesDir: join(PROJECT_ROOT, 'testing', 'fixtures'),
    runDir: context.runDir,
    llm,
    stallMs: options.stallMs,
    onProgress: reporter.onProgress,
  }

  const startedAt = new Date()
  const runMs = Date.now()
  let transport: Awaited<ReturnType<typeof TestTransport.launch>>

  // ———— 启动 + 握手 ————
  try {
    transport = await TestTransport.launch({
      appEntry,
      dataHome: context.dataHome,
      userDataDir: context.userDataDir,
    })
  } catch (error) {
    const message = error instanceof TransportError ? error.message : String(error)
    console.error(`应用启动失败: ${message}`)
    return 2
  }

  try {
    const hello = await transport.hello()
    const expectedHome = resolve(context.dataHome)
    if (hello.dataHome !== expectedHome) {
      console.error(`数据根未隔离: app=${hello.dataHome} 期望=${expectedHome}`)
      await transport.quit().catch(() => transport.kill())
      return 2
    }
    await transport.command({ cmd: 'settings.provision', llm })

    reporter.caseStart(options.save ?? 'quick', 0, 1, fixtureLabel)

    // ———— 执行（quick 默认不重试，环境失败可直接重跑或加 --retry）————
    let result: CaseResult | null = null
    let lastEnvError = ''
    for (let attempt = 0; attempt <= options.retry; attempt++) {
      if (attempt > 0 && sourceDir && caseDir) {
        await rm(caseDir, { recursive: true, force: true })
        await cp(sourceDir, caseDir, { recursive: true, filter: createCopyFilter(sourceDir) })
      }
      try {
        result = await runner.runCaseOnce(
          transport,
          testCase,
          attempt,
          runnerOptions,
          caseDir,
          null,
        )
        break
      } catch (error) {
        if (error instanceof runner.EnvFailure || error instanceof TransportError) {
          lastEnvError =
            error instanceof runner.EnvFailure ? error.message : `传输错误: ${error.message}`
          if (transport.isDead()) break
          if (attempt < options.retry) {
            log(`  ↻ 环境失败，重试第 ${attempt + 1} 次：${oneLine(lastEnvError, 100)}`)
          }
          continue
        }
        throw error
      }
    }
    if (!result) {
      result = {
        name: testCase.name,
        verdict: 'env-fail',
        durationMs: 0,
        retried: true,
        envError: lastEnvError || '未得到执行结果',
        steps: [],
        toolCalls: [],
      }
    }

    await transport.quit()

    // ———— 收尾：语义化目录 + 报告 + 固化 ————
    const durationMs = Date.now() - runMs
    const summary: RunSummary = {
      startedAt: startedAt.toISOString(),
      dataHome: context.dataHome,
      appVersion: hello.appVersion,
      total: 1,
      passed: result.verdict === 'pass' ? 1 : 0,
      failed: result.verdict === 'fail' ? 1 : 0,
      envFailed: result.verdict === 'env-fail' ? 1 : 0,
      durationMs,
    }
    const finalDir = await finalizeRunDir(context.runDir, {
      startedAt,
      scope: options.save ? `quick-${sanitizeSegment(options.save)}` : 'quick',
      verdicts: `p${summary.passed}-f${summary.failed}-e${summary.envFailed}`,
    })
    summary.dataHome = join(finalDir, 'home')
    const { markdownPath } = await report.writeReports(finalDir, summary, [result])

    reporter.caseEnd(result, result.verdict === 'pass' ? undefined : buildReplay(options))
    reporter.summary([result], durationMs)

    let caseFile: string | null = null
    if (options.save) {
      try {
        caseFile = await saveCaseFile(options, steps, join(PROJECT_ROOT, 'testing', 'cases'))
        log(`已固化用例: ${caseFile}`)
      } catch (error) {
        console.error(`固化用例失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    const judgeFailure = result.steps.find((step) => step.judge?.pass === false)
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({
          verdict: result.verdict,
          durationMs,
          tools: result.toolCalls,
          reply: result.steps.map((step) => step.assistantText).join('\n'),
          failures: result.steps.flatMap((step) => step.failures.map((failure) => failure.detail)),
          judge: judgeFailure?.judge ?? null,
          envError: result.envError ?? null,
          caseDir: caseDir,
          runDir: finalDir,
          report: markdownPath,
          caseFile,
        })}\n`,
      )
    } else if (result.verdict !== 'pass') {
      log(`证据: ${markdownPath}`)
      if (caseDir) log(`用例目录: ${caseDir}`)
    } else if (caseDir && options.verbose) {
      log(`用例目录: ${caseDir}`)
    }

    if (result.verdict === 'fail') return 1
    if (result.verdict === 'env-fail') return 2
    return 0
  } catch (error) {
    transport.kill()
    console.error(`执行中断: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}

/** 失败时给出可复制的复跑命令（把本次参数原样带回）。 */
function buildReplay(options: QuickOptions): string {
  const parts: string[] = []
  const first = options.messages[0] ?? ''
  parts.push(`npm run t -- "${first.replaceAll('"', '\\"')}"`)
  if (options.fixture) parts.push(`--fixture ${options.fixture}`)
  if (options.dir) parts.push(`-d "${options.dir}"`)
  if (options.tools?.length) parts.push(`-t ${options.tools.join(',')}`)
  for (const file of options.files) {
    const entry = Object.entries(file.expect)[0]
    if (!entry) continue
    const [kind, value] = entry
    parts.push(
      kind === 'exists'
        ? `-f "${file.path}:exists"`
        : `-f "${file.path}:${kind}=${String(value)}"`,
    )
  }
  if (options.judge) parts.push(`-j "${options.judge}"`)
  for (const message of options.messages.slice(1)) parts.push(`--send "${message}"`)
  return parts.join(' ')
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(
      `未预期错误: ${error instanceof Error ? error.stack ?? error.message : String(error)}`,
    )
    process.exit(2)
  },
)
