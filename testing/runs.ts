/**
 * 运行目录工具：命名、语义化重命名、历史清理。
 * suite（回归运行）与 quick（即席测试）共用，保证两者目录风格一致：
 * `<本地YYYYMMDD-HHmmss>__<范围>__p<通过>-f<失败>-e<环境失败>`。
 *
 * 只依赖 node 内置模块，可在 PARALLAX_TEST_HOME 就位前加载。
 */

import { readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 保留最近多少次运行（按修改时间），更早的清理。 */
export const KEEP_RUNS = 10
/** 新命名（20261109-161508__…）与旧命名（run-…）都纳入清理范围 */
export const RUN_DIR_PATTERN = /^(run-|\d{8}-\d{6}__)/

/** 只保留最近 keep 次 run 目录（按修改时间），更早的清理（失败现场有限保留）。 */
export async function pruneOldRuns(reportRoot: string, keep = KEEP_RUNS): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(reportRoot)
  } catch {
    return
  }
  const runs: Array<{ name: string; mtime: number }> = []
  for (const name of entries) {
    if (!RUN_DIR_PATTERN.test(name)) continue
    try {
      runs.push({ name, mtime: (await stat(join(reportRoot, name))).mtimeMs })
    } catch {
      // 目录刚被并发删除等情况忽略
    }
  }
  runs.sort((a, b) => a.mtime - b.mtime)
  for (const item of runs.slice(0, Math.max(0, runs.length - keep))) {
    await rm(join(reportRoot, item.name), { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 本地时间戳 `YYYYMMDD-HHmmss`（字典序 = 时间序，便于目录列表浏览）。 */
export function localStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** 过滤路径片段里的非法字符，并限制长度（用于 filter 子串进目录名）。 */
export function sanitizeSegment(value: string): string {
  return value.replace(/[^\w.-]+/g, '_').slice(0, 24)
}

export interface FinalizeRunOptions {
  startedAt: Date
  /** all / smoke / filter-xxx / quick */
  scope: string
  /** `p1-f0-e0` */
  verdicts: string
}

/**
 * 跑完后把临时 run 目录重命名为语义化名字（结果已知）。Windows 下 Electron
 * 刚退出时目录可能仍被短暂占用，重试几次；仍失败则保留临时名继续出报告。
 */
export async function finalizeRunDir(
  runDir: string,
  options: FinalizeRunOptions,
): Promise<string> {
  const finalDir = join(
    dirname(runDir),
    `${localStamp(options.startedAt)}__${options.scope}__${options.verdicts}`,
  )
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(runDir, finalDir)
      return finalDir
    } catch {
      await new Promise((done) => setTimeout(done, 250))
    }
  }
  console.warn(`运行目录重命名失败（可能被占用），保留临时名: ${runDir}`)
  return runDir
}

/** 目录名里的范围段：filter > smoke > all。 */
export function scopeFromArgs(args: { filter?: string; smoke?: boolean }): string {
  if (args.filter) return `filter-${sanitizeSegment(args.filter)}`
  return args.smoke ? 'smoke' : 'all'
}
