import { readJson, writeJson } from './json-store'
import { PARALLAX_PATHS } from './paths'
import type {
  TokenUsageDayStat,
  TokenUsageModelStat,
  TokenUsageSnapshot,
  TokenUsageToday,
} from '../../shared/types'

/** 单日单模型的用量累计：数值均来自 LLM 返回的 usage（统计口径，非计费账单） */
export interface TokenUsageEntry {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  requests: number
}

/** days[本地日期][模型名]：以天为维度、按模型累计 */
export interface TokenUsageFile {
  days: Record<string, Record<string, TokenUsageEntry>>
}

/** 记一笔的入参，与 llm/client 的 LlmUsage 结构一致（storage 不反向依赖 agent-runtime） */
export interface TokenUsageDelta {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** 本地时间 YYYY-MM-DD：用量按用户所在时区的自然日切分 */
function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 单例缓存：并发会话同时记账改的是同一份内存对象；落盘走 writeJson 的按文件串行 */
let cachePromise: Promise<TokenUsageFile> | null = null

function ensureCache(): Promise<TokenUsageFile> {
  cachePromise ??= readJson<TokenUsageFile>(PARALLAX_PATHS.tokenUsageFile).then(file =>
    file && typeof file === 'object' && typeof file.days === 'object' && file.days !== null
      ? { days: file.days }
      : { days: {} },
  )
  return cachePromise
}

/** 记一笔 LLM 返回的 usage（provider 未上报时调用方不调）。失败静默：统计绝不影响对话主流程 */
export async function recordTokenUsage(model: string, usage: TokenUsageDelta): Promise<void> {
  if (!model) return
  try {
    const file = await ensureCache()
    const day = localDayKey(new Date())
    const byModel = file.days[day] ?? {}
    file.days[day] = byModel
    const entry = byModel[model] ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }
    byModel[model] = entry
    entry.inputTokens += usage.inputTokens
    entry.outputTokens += usage.outputTokens
    entry.cacheReadTokens += usage.cacheReadTokens
    entry.cacheWriteTokens += usage.cacheWriteTokens
    entry.requests += 1
    await writeJson(PARALLAX_PATHS.tokenUsageFile, file)
  } catch {
    // 记账失败只丢当次统计
  }
}

/** 汇总近 [dayCount] 天（含今天）的用量快照，供欢迎页图表使用 */
export async function loadTokenUsageSnapshot(dayCount = 7): Promise<TokenUsageSnapshot> {
  const file = await ensureCache()
  const now = new Date()
  const keys: string[] = []
  for (let offset = dayCount - 1; offset >= 0; offset--) {
    keys.push(localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)))
  }

  const days: TokenUsageDayStat[] = keys.map(date => {
    const stat: TokenUsageDayStat = { date, inputTokens: 0, outputTokens: 0, requests: 0, cacheReadTokens: 0 }
    for (const entry of Object.values(file.days[date] ?? {})) {
      stat.inputTokens += entry.inputTokens
      stat.outputTokens += entry.outputTokens
      stat.requests += entry.requests
      stat.cacheReadTokens += entry.cacheReadTokens
    }
    return stat
  })

  const models = new Map<string, TokenUsageModelStat>()
  for (const key of keys) {
    for (const [model, entry] of Object.entries(file.days[key] ?? {})) {
      const stat = models.get(model) ?? { model, inputTokens: 0, outputTokens: 0, requests: 0, cacheReadTokens: 0 }
      stat.inputTokens += entry.inputTokens
      stat.outputTokens += entry.outputTokens
      stat.requests += entry.requests
      stat.cacheReadTokens += entry.cacheReadTokens
      models.set(model, stat)
    }
  }
  const modelStats = [...models.values()].sort(
    (a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
  )

  const totals = modelStats.reduce(
    (acc, stat) => ({
      inputTokens: acc.inputTokens + stat.inputTokens,
      outputTokens: acc.outputTokens + stat.outputTokens,
      requests: acc.requests + stat.requests,
      cacheReadTokens: acc.cacheReadTokens + stat.cacheReadTokens,
    }),
    { inputTokens: 0, outputTokens: 0, requests: 0, cacheReadTokens: 0 },
  )
  const todayStat = days[days.length - 1]
  const today: TokenUsageToday = {
    inputTokens: todayStat.inputTokens,
    outputTokens: todayStat.outputTokens,
    requests: todayStat.requests,
    cacheReadTokens: todayStat.cacheReadTokens,
    activeModels: Object.keys(file.days[keys[keys.length - 1]] ?? {}).length,
  }
  return { days, models: modelStats, today, totals }
}
