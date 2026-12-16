import { randomUUID } from 'node:crypto'
import { PLATFORM_TEMPLATES, platformTemplate } from '../../shared/platform'
import type {
  ApiProfile,
  AppSettings,
  LogCategoryConfig,
} from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'
import { readJson, writeJson } from '../storage/json-store'

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {}
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function defaultLogCategories(): Record<string, LogCategoryConfig> {
  return {
    system: { console: true, file: true },
    llm: { console: true, file: false },
  }
}

export function defaultProfile(): ApiProfile {
  const template = platformTemplate('deepseek')
  return {
    id: randomUUID(),
    name: template.name,
    protocol: template.protocol,
    baseUrl: template.baseUrl,
    model: template.model,
    apiKey: '',
  }
}

function parseProfile(value: unknown): ApiProfile {
  const json = asRecord(value)
  const protocol = asString(json.protocol) === 'anthropic' ? 'anthropic' : 'openai'
  return {
    id: asString(json.id) || randomUUID(),
    name: asString(json.name),
    protocol,
    baseUrl: asString(json.baseUrl),
    apiKey: asString(json.apiKey),
    model: asString(json.model),
  }
}

/** 旧格式（platform + apiConfigs / 顶层 apiKey+chatUrl）一次性迁移。 */
function migrateLegacyProfiles(json: JsonRecord): {
  profiles: ApiProfile[]
  activeProfileId: string
} {
  const platform = asString(json.platform, 'deepseek')
  const rawConfigs = asRecord(json.apiConfigs)
  const configs: Record<string, JsonRecord> = {}
  for (const [key, value] of Object.entries(rawConfigs)) {
    configs[key] = asRecord(value)
  }
  const legacyApiKey = asString(json.apiKey)
  const legacyChatUrl = asString(json.chatUrl)
  if (Object.keys(configs).length === 0 && (legacyApiKey || legacyChatUrl)) {
    configs[platform] = { apiKey: legacyApiKey, chatUrl: legacyChatUrl }
  }
  if (!(platform in configs)) configs[platform] = {}

  const profiles = Object.entries(configs).map(([key, config]) => {
    const template = PLATFORM_TEMPLATES[key]
    const fallback = template ?? PLATFORM_TEMPLATES.deepseek
    const chatUrl = asString(config.chatUrl).trim()
    const model = asString(config.model).trim()
    return {
      // 确定性 id：多个窗口并发迁移会生成相同结果，写盘等价
      id: `migrated-${key}`,
      // 未知平台沿用 Flutter 版行为：名称直接用平台 key
      name: template?.name ?? key,
      protocol: key === 'anthropic' ? 'anthropic' : 'openai',
      baseUrl: chatUrl || fallback.baseUrl,
      apiKey: asString(config.apiKey),
      model: model || fallback.model,
    } satisfies ApiProfile
  })

  return { profiles, activeProfileId: `migrated-${platform}` }
}

function parseProfiles(json: JsonRecord): {
  profiles: ApiProfile[]
  activeProfileId: string
} {
  const rawProfiles = json.profiles
  if (Array.isArray(rawProfiles)) {
    return {
      profiles: rawProfiles.map(parseProfile),
      activeProfileId: asString(json.activeProfileId),
    }
  }
  return migrateLegacyProfiles(json)
}

function parseLogCategories(json: JsonRecord): Record<string, LogCategoryConfig> {
  const raw = asRecord(json.logCategories)
  if (Object.keys(raw).length === 0) return defaultLogCategories()
  const result: Record<string, LogCategoryConfig> = {}
  for (const [key, value] of Object.entries(raw)) {
    const entry = asRecord(value)
    result[key] = {
      console: asBoolean(entry.console, true),
      file: asBoolean(entry.file, true),
    }
  }
  // llm 分类的控制台输出由细粒度请求/回复开关负责，这里恒开
  const llm = result.llm ?? { console: true, file: false }
  result.llm = { ...llm, console: true }
  // system 分类缺失时补默认（设置弹窗直接绑定这两项）
  result.system = result.system ?? { console: true, file: true }
  return result
}

/** 把任意 JSON 规范化为 AppSettings；profiles 至少一条且 activeProfileId 有效。 */
export function normalizeSettings(value: unknown): AppSettings {
  const json = asRecord(value)
  const parsed = parseProfiles(json)

  let profiles = parsed.profiles
  if (profiles.length === 0) profiles = [defaultProfile()]

  let activeProfileId = parsed.activeProfileId
  if (!profiles.some((profile) => profile.id === activeProfileId)) {
    activeProfileId = profiles[0].id
  }

  return {
    profiles,
    activeProfileId,
    webSearchApiKey: asString(json.webSearchApiKey).trim(),
    agentSystemPrompt: asString(json.agentSystemPrompt),
    agentUsageRules: asString(json.agentUsageRules),
    panelAppIds: asStringArray(json.panelAppIds),
    logCategories: parseLogCategories(json),
    userName: asString(json.userName).trim().slice(0, 16),
    // 头像直接进 DOM src，只认 data:image/ 前缀，脏数据回退占位图
    userAvatar: asString(json.userAvatar).startsWith('data:image/')
      ? asString(json.userAvatar)
      : '',
    sidePanelSide: json.sidePanelSide === 'right' ? 'right' : 'left',
  }
}

export function defaultSettings(): AppSettings {
  return normalizeSettings({})
}

export async function loadSettings(): Promise<AppSettings> {
  const raw = await readJson<unknown>(PARALLAX_PATHS.settingsFile)
  return normalizeSettings(raw)
}

export async function saveSettings(value: AppSettings): Promise<AppSettings> {
  const normalized = normalizeSettings(value)
  await writeJson(PARALLAX_PATHS.settingsFile, normalized)
  return normalized
}
