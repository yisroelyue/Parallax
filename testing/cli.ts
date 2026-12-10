/**
 * 测试 CLI 入口（外部 AI 代理 / 人共用的稳定接口）：
 *
 *   npx tsx testing/cli.ts [--filter <名称子串>] [--smoke] [--bail]
 *                          [--failed] [--json] [--quiet] [--verbose]
 *                          [--stall <秒>] [--report-dir <目录>]
 *
 * LLM 凭据零配置：直接读用户配置（~/.parallax/setting/parallax_settings.json）
 * 的当前 profile，与生产 withLlmConfig 同一来源；apiKey 不进用例、报告与输出。
 *
 * 退出码：0 全过；1 存在断言失败（产品问题）；2 环境故障（应用起不来 /
 * 凭据缺失 / 用例不存在 / 全部用例环境失败）。
 *
 * 本文件只依赖 node 内置模块 + bootstrap（同样只依赖 node 内置）：suite
 * （含 judge → agent-runtime/llm/client → storage/paths）必须在
 * PARALLAX_TEST_HOME 就位后才能加载 —— paths.ts 在 import 时求值数据根，
 * 静态 import 会导致 judge 的 token 记账写进真实 ~/.parallax/token_usage.json。
 * 所以这里用动态 import。
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunContext, readLlmCredential } from './bootstrap'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..')

export interface CliArgs {
  filter?: string
  smoke?: boolean
  reportDir?: string
  /** 首个失败后立即停止（不浪费后续 LLM 调用） */
  bail?: boolean
  /** 只重跑最近一次运行中非 pass 的用例 */
  failed?: boolean
  /** 结束时输出一行结构化 JSON（进度信息全部静默） */
  json?: boolean
  /** 只输出失败与汇总 */
  quiet?: boolean
  /** 输出成功步骤的回复预览与工具结果 */
  verbose?: boolean
  /** 停滞判定阈值（毫秒），默认 90000 */
  stallMs?: number
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--filter') args.filter = argv[++index]
    else if (arg === '--smoke') args.smoke = true
    else if (arg === '--report-dir') args.reportDir = argv[++index]
    else if (arg === '--bail') args.bail = true
    else if (arg === '--failed') args.failed = true
    else if (arg === '--json') args.json = true
    else if (arg === '--quiet') args.quiet = true
    else if (arg === '--verbose') args.verbose = true
    else if (arg === '--stall') {
      const seconds = Number(argv[++index])
      if (!Number.isFinite(seconds) || seconds <= 0) {
        console.error('--stall 需要正数秒数')
        process.exit(2)
      }
      args.stallMs = Math.round(seconds * 1000)
    } else {
      console.error(`未知参数: ${arg}`)
      process.exit(2)
    }
  }
  return args
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  const llm = readLlmCredential()

  // 建隔离目录 + 锁定 PARALLAX_TEST_HOME，之后才能加载业务模块
  const context = await createRunContext({ projectRoot: PROJECT_ROOT, reportDir: args.reportDir })

  const { runSuite } = await import('./suite')
  return runSuite({
    args,
    llm,
    projectRoot: context.projectRoot,
    reportRoot: context.reportRoot,
    runDir: context.runDir,
    dataHome: context.dataHome,
    userDataDir: context.userDataDir,
  })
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
