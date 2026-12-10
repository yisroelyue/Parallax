/**
 * 测试引导：LLM 凭据读取 + 隔离运行目录创建。
 *
 * 约束（与 cli.ts 同）：本文件只依赖 node 内置模块，**不得 import 任何业务
 * 模块**。业务模块（judge → agent-runtime/llm/client → storage/paths）在
 * import 时求值数据根，必须在 PARALLAX_TEST_HOME 就位后动态 import。
 */

import { readFileSync } from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export interface LlmCredential {
  url: string
  apiKey: string
  model: string
  platform?: string
}

/**
 * 凭据来源：真实用户配置（~/.parallax/setting/parallax_settings.json）的当前
 * profile —— 与生产 withLlmConfig 同一来源、同一 activeProfile 语义，
 * 本地跑测试零配置。凭据经 settings.provision 写入隔离数据根后，
 * app 侧走的仍是生产的读设置链路。
 *
 * 这里刻意手写路径而不 import services/settings.ts：settings.ts 传递依赖
 * storage/paths.ts，其在 import 时求值数据根，提前加载会把 harness 进程的
 * PARALLAX_PATHS 固化在 PARALLAX_TEST_HOME 设置之前。也因此固定用 homedir()：
 * 凭据永远来自真实配置，数据根才走隔离目录。
 */
export function readLlmCredential(): LlmCredential {
  const settingsFile = join(homedir(), '.parallax', 'setting', 'parallax_settings.json')
  try {
    const json = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
      profiles?: Array<{
        id?: string
        baseUrl?: string
        apiKey?: string
        model?: string
        protocol?: string
      }>
      activeProfileId?: string
    }
    const profiles = Array.isArray(json.profiles) ? json.profiles : []
    const profile = profiles.find((item) => item.id === json.activeProfileId) ?? profiles[0]
    if (profile?.baseUrl?.trim() && profile.apiKey && profile.model?.trim()) {
      return {
        url: profile.baseUrl.trim(),
        apiKey: profile.apiKey,
        model: profile.model.trim(),
        platform: profile.protocol,
      }
    }
  } catch {
    // 文件不存在 / 格式损坏：落到下方统一报错
  }
  console.error(
    `未读到可用的模型配置（${settingsFile} 的当前 profile 缺 url/apiKey/model）。` +
      '请先在应用设置里配好模型，再跑测试。',
  )
  process.exit(2)
}

export interface RunContext {
  projectRoot: string
  reportRoot: string
  /** 本次运行的临时目录（跑完后由 finalizeRunDir 重命名） */
  runDir: string
  dataHome: string
  userDataDir: string
}

/**
 * 创建一次性隔离运行目录并锁定本进程数据根：
 * - `reportRoot`：报告根（默认 projectRoot/testing/report）
 * - `runDir`：本次运行目录（临时名 run-<ISO>）
 * - `dataHome`：app 数据根（经 PARALLAX_TEST_HOME 注入）
 * - `userDataDir`：Electron userData（经 PARALLAX_TEST_USER_DATA 注入）
 *
 * 副作用：设置 `process.env.PARALLAX_TEST_HOME` —— 必须在动态 import 业务模块前。
 */
export async function createRunContext(options: {
  projectRoot: string
  /** 相对 projectRoot 的报告根（缺省 testing/report） */
  reportDir?: string
  /** 运行目录前缀（缺省 run），quick 可用 quick-run 便于区分 */
  prefix?: string
}): Promise<RunContext> {
  const reportRoot = resolve(options.projectRoot, options.reportDir ?? join('testing', 'report'))
  const prefix = options.prefix ?? 'run'
  const runDir = join(reportRoot, `${prefix}-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`)
  const dataHome = join(runDir, 'home')
  const userDataDir = join(runDir, 'userData')
  await mkdir(dataHome, { recursive: true })
  await mkdir(userDataDir, { recursive: true })
  process.env.PARALLAX_TEST_HOME = resolve(dataHome)
  return { projectRoot: options.projectRoot, reportRoot, runDir, dataHome, userDataDir }
}

/** 应用主进程入口（out/main/index.js）。 */
export function appEntryPath(projectRoot: string): string {
  return join(projectRoot, 'out', 'main', 'index.js')
}

/**
 * 把数据目录合并进隔离数据根：内容级覆盖复制（fs.cp 语义，目标已有文件
 * 同名覆盖、其余保留）。面向「应用自身的数据」而非用例文件——fixture
 * 进 caseDir 供文件断言与 `${caseDir}` 引用，data 进 dataHome 让被测
 * 应用看到（如用户 Bot 目录、预设配置）。调用方保证在应用读取前完成。
 */
export async function mergeIntoDataHome(dataHome: string, sources: string[]): Promise<void> {
  for (const source of sources) {
    await cp(source, dataHome, { recursive: true })
  }
}
