import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BotDefinition } from '../../../shared/bot-protocol.js'
import type { BotModule, BotToolDefinition } from '../bot/types.js'
import { BOT_MODULES } from '../bots/index.js'
import { BOT_AVATAR_FILES } from './bot-assets.js'
import {
  PARALLAX_PATHS, userBotDefinitionFile, userBotDir, userBotToolsFile,
} from '../../storage/paths.js'

/**
 * Bot 加载器（唯一实现）：内置模块 + 用户目录。
 *
 * 用户 Bot 的形态与协议见 AGENTS.md「Bot」一节：
 * `~/.parallax/bots/<id>/` 下放 `bot.json`（必填）、`tools.js`（可选）、
 * `rules.md` / 头像（avatar.svg / avatar.png / avatar.jpg，可选）。目录名即 id，不做任意路径拼接。
 *
 * 用户代码在主进程内执行，没有沙箱；加载只保证错误隔离，不是安全边界。
 */

export interface BotLoadError {
  id: string
  /** 出错文件（通常是 bot.json / tools.js） */
  path: string
  message: string
}

export interface BotCatalog {
  modules: BotModule[]
  errors: BotLoadError[]
}

const BOT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
const MAX_CUSTOM_TOOLS = 32

/** 工具代码缓存：按 Bot id 记录内容 hash，hash 不变不重复加载。 */
const toolCache = new Map<string, { hash: string; tools: BotToolDefinition[] }>()

function fail(message: string): never {
  throw new Error(message)
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') fail(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) fail(`${field} 不能为空`)
  if (trimmed.length > max) fail(`${field} 不能超过 ${max} 个字符`)
  return trimmed
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  return text(value, field, max)
}

function numberIn(value: unknown, field: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} 必须是数字`)
  if (value < min || value > max) fail(`${field} 必须在 ${min} 到 ${max} 之间`)
  return Math.floor(value)
}

function toolWhitelist(value: unknown): string[] {
  if (value === undefined || value === null) fail('tools 不能为空（没有工具就写 []）')
  if (!Array.isArray(value)) fail('tools 必须是字符串数组')
  if (value.length > 64) fail('tools 最多 64 项')
  const names = value.map((item, index) => {
    const name = text(item, `tools[${index}]`, 64)
    if (!TOOL_NAME_PATTERN.test(name)) fail(`tools[${index}] 只能包含字母、数字、下划线、连字符`)
    return name
  })
  return [...new Set(names)]
}

/** 把 bot.json 归一化成 BotDefinition；任何不合法都抛错，由扫描层收集为加载错误。 */
function toUserDefinition(id: string, raw: unknown): BotDefinition {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('bot.json 必须是对象')
  const value = raw as Record<string, unknown>
  // 旧用户定义在加载时归一化。
  const interactionType = value.interactionType === undefined
    ? value.taskType === 'persistent' ? 'task' : value.taskType === 'one-shot' ? 'stateless' : undefined
    : value.interactionType
  if (interactionType !== 'stateless' && interactionType !== 'task' && interactionType !== 'conversation') fail('interactionType 必须为 stateless、task 或 conversation')
  if (typeof value.agentVisible !== 'boolean') fail('agentVisible 必须是布尔值')
  const avatarBg = optionalText(value.avatarBg, 'avatarBg', 32)
  return {
    id,
    source: 'user',
    interactionType,
    agentVisible: value.agentVisible,
    name: text(value.name, 'name', 40),
    tag: text(value.tag, 'tag', 20),
    description: text(value.description, 'description', 500),
    tools: toolWhitelist(value.tools),
    ...(avatarBg ? { avatarBg } : {}),
    maxSteps: numberIn(value.maxSteps, 'maxSteps', 1, 100, 8),
    timeoutMs: numberIn(value.timeoutMs, 'timeoutMs', 5_000, 600_000, 120_000),
  }
}

/** 一个 Bot 可被 @ 命中的全部写法。 */
export function definitionKeys(definition: BotDefinition): string[] {
  return [definition.id, definition.name, definition.tag]
}

function builtinKeys(): Set<string> {
  const keys = new Set<string>()
  for (const module of BOT_MODULES) {
    for (const key of definitionKeys(module.definition)) keys.add(key.toLowerCase())
  }
  return keys
}

/** 扫描 `~/.parallax/bots/<id>/bot.json`；单个 Bot 失败只记录错误，不影响其他 Bot。 */
async function scanUserBots(): Promise<BotCatalog> {
  let entries
  try {
    entries = await readdir(PARALLAX_PATHS.botsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { modules: [], errors: [] }
    throw error
  }

  const builtin = builtinKeys()
  const used = new Set(builtin)
  const modules: BotModule[] = []
  const errors: BotLoadError[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const id = entry.name
    const path = userBotDefinitionFile(id)
    if (!BOT_ID_PATTERN.test(id)) {
      errors.push({ id, path, message: '目录名必须是 1-32 位小写字母/数字/连字符，且以字母开头' })
      continue
    }
    if (!existsSync(path)) {
      // 没有 bot.json 的目录不是用户 Bot：内置 id 静默跳过（只有 data/ 与 rules.custom.md）；
      // 其它目录只有在出现定义文件迹象时才报错，避免把纯运行目录当成写坏的 Bot。
      if (builtin.has(id)) continue
      const root = userBotDir(id)
      const looksLikeDefinition = ['tools.js', 'tools.mjs', 'background.js', 'background.mjs', 'rules.md', ...BOT_AVATAR_FILES, 'welcome.vue']
        .some((name) => existsSync(join(root, name)))
      if (looksLikeDefinition) errors.push({ id, path, message: '缺少 bot.json' })
      continue
    }
    if (builtin.has(id)) {
      errors.push({ id, path, message: '与内置 Bot 的 id 重名，已跳过' })
      continue
    }
    try {
      const raw = JSON.parse((await readFile(path, 'utf8')).replace(/^﻿/, '')) as unknown
      const definition = toUserDefinition(id, raw)
      for (const key of definitionKeys(definition)) {
        if (used.has(key.toLowerCase())) fail(`id/名称/标签与已有 Bot 冲突：${key}`)
      }
      for (const key of definitionKeys(definition)) used.add(key.toLowerCase())
      modules.push({ definition, tools: [] })
    } catch (error) {
      errors.push({ id, path, message: error instanceof Error ? error.message : String(error) })
    }
  }

  return { modules, errors }
}

/** 内置 + 用户 Bot 的完整目录；每次调用都重新扫描用户目录，改 bot.json 即时生效。 */
export async function loadBotCatalog(): Promise<BotCatalog> {
  const user = await scanUserBots()
  return { modules: [...BOT_MODULES, ...user.modules], errors: user.errors }
}

export async function loadBotModules(): Promise<BotModule[]> {
  return (await loadBotCatalog()).modules
}

export async function findBotModule(idOrName: string): Promise<BotModule | undefined> {
  const key = idOrName.trim().toLowerCase()
  if (!key) return undefined
  const { modules } = await loadBotCatalog()
  return modules.find(module => definitionKeys(module.definition).some(value => value.toLowerCase() === key))
}

async function resolveUserToolsFile(botId: string): Promise<string | null> {
  const js = userBotToolsFile(botId)
  const mjs = join(userBotDir(botId), 'tools.mjs')
  const hasJs = existsSync(js)
  const hasMjs = existsSync(mjs)
  if (hasJs && hasMjs) fail('tools.js 与 tools.mjs 不能同时存在')
  return hasMjs ? mjs : hasJs ? js : null
}

function validateTools(value: unknown, definition: BotDefinition): BotToolDefinition[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('tools.js 必须导出 { tools: [...] }')
  }
  const raw = (value as { tools?: unknown }).tools
  if (raw === undefined) return []
  if (!Array.isArray(raw)) fail('tools 必须是数组')
  if (raw.length > MAX_CUSTOM_TOOLS) fail(`自有工具最多 ${MAX_CUSTOM_TOOLS} 个`)

  const seen = new Set<string>()
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`tools[${index}] 必须是对象`)
    const tool = item as Record<string, unknown>
    const name = text(tool.name, `tools[${index}].name`, 64)
    if (!TOOL_NAME_PATTERN.test(name)) fail(`tools[${index}].name 只能包含字母、数字、下划线、连字符`)
    if (seen.has(name)) fail(`工具名重复：${name}`)
    seen.add(name)
    const description = text(tool.description, `tools[${index}].description`, 2000)
    if (!tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters)) {
      fail(`tools[${index}].parameters 必须是 JSON Schema 对象`)
    }
    if (typeof tool.execute !== 'function') fail(`tools[${index}].execute 必须是函数`)
    return {
      name,
      description,
      parameters: tool.parameters as Record<string, unknown>,
      execute: tool.execute as BotToolDefinition['execute'],
    }
  })
}

/**
 * 加载某个 Bot 的自有工具。
 *
 * 用户代码先按内容 hash 复制成同目录隐藏副本（`.tools-<hash>.js/.mjs`）再 import：
 * - hash 不变复用同一副本，模块缓存自然命中；
 * - 内容变化得到新文件名，绕开 Node 模块缓存，实现热更新；
 * - 副本与源码同目录，`require('./helper.js')` 等相对路径仍然有效。
 *
 * 用户目录里如果有 package.json，模块类型（CJS/ESM）按 Node 原生规则决定。
 */
export async function loadBotTools(definition: BotDefinition): Promise<BotToolDefinition[]> {
  if (definition.source === 'builtin') {
    return BOT_MODULES.find(module => module.definition.id === definition.id)?.tools ?? []
  }

  const sourceFile = await resolveUserToolsFile(definition.id)
  if (!sourceFile) return []

  const source = await readFile(sourceFile, 'utf8')
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 16)
  const cached = toolCache.get(definition.id)
  if (cached?.hash === hash) return cached.tools

  const extension = sourceFile.endsWith('.mjs') ? '.mjs' : '.js'
  const compiled = join(userBotDir(definition.id), `.tools-${hash}${extension}`)
  if (!existsSync(compiled)) await writeFile(compiled, source, 'utf8')

  let loaded: unknown
  try {
    loaded = await import(pathToFileURL(compiled).href)
  } catch (error) {
    fail(`tools.js 加载失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const exported = (loaded as { default?: unknown }).default ?? loaded
  const tools = validateTools(exported, definition)
  toolCache.set(definition.id, { hash, tools })
  return tools
}

/** 清空工具缓存（测试与「重新加载」使用）。 */
export function clearBotToolCache(): void {
  toolCache.clear()
}
