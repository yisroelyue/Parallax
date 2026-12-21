import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { PERSONALITY_PRESETS, type AgentPersonality } from '../../shared/agent-protocol'
import type { ConversationPosition } from '../../shared/summon'
import type { MenuLayout, StartupAnimation, ThemeName } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'

/**
 * 个人偏好的小文件持久化：
 * - `setting/personality.json`：`{name}`（紧凑 JSON），默认 humor；
 * - `setting/menu_theme.json`：`{theme:'dark'|'light'}`（2 空格缩进），默认 dark。
 * - `setting/menu_layout.json`：左区隐藏的区块 ID，缺失时默认全部显示；
 * - `setting/conversation_position.json`：`{position}`，对话卡位置菜单的选择，默认 center。
 *
 * 之所以与 parallax_settings.json 分开，是为了避免两个窗口并发写同一文件。
 * 性格预设的取值与文案统一在 shared/agent-protocol.ts（PERSONALITY_PRESETS）。
 */

/** 只认自有键，避免 `constructor`/`toString` 之类的原型属性被当成预设。 */
function isPresetKey(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(PERSONALITY_PRESETS, value)
}

/** 解析性格输入：精确名 > 唯一前缀匹配；无命中或前缀歧义时 key 为 null。 */
export function resolvePersonality(input: string): {
  key: string | null
  candidates: string[]
} {
  const key = input.trim().toLowerCase()
  if (isPresetKey(key)) return { key, candidates: [] }
  const matches = Object.keys(PERSONALITY_PRESETS)
    .filter((name) => name.startsWith(key))
    .sort()
  return matches.length === 1
    ? { key: matches[0], candidates: [] }
    : { key: null, candidates: matches }
}

export async function loadPersonality(): Promise<AgentPersonality> {
  try {
    const json = JSON.parse(await readFile(PARALLAX_PATHS.personalityFile, 'utf8')) as {
      name?: unknown
    }
    const value = String(json.name ?? 'humor')
    return isPresetKey(value) ? (value as AgentPersonality) : 'humor'
  } catch {
    return 'humor'
  }
}

export async function savePersonality(name: string): Promise<void> {
  await mkdir(dirname(PARALLAX_PATHS.personalityFile), { recursive: true })
  await writeFile(PARALLAX_PATHS.personalityFile, JSON.stringify({ name }), 'utf8')
}

let themeCached = false
let darkTheme = true

/** 启动时读取一次；之后只信任内存值（与 Flutter 一致）。 */
export async function loadMenuTheme(): Promise<ThemeName> {
  if (themeCached) return darkTheme ? 'dark' : 'light'
  themeCached = true
  try {
    const json = JSON.parse(await readFile(PARALLAX_PATHS.menuThemeFile, 'utf8')) as unknown
    darkTheme =
      json !== null && typeof json === 'object' && (json as { theme?: unknown }).theme === 'light'
        ? false
        : true
  } catch {
    // 缺失/损坏时保持默认深色
  }
  return darkTheme ? 'dark' : 'light'
}

export async function saveMenuTheme(dark: boolean): Promise<ThemeName> {
  darkTheme = dark
  themeCached = true
  try {
    await mkdir(dirname(PARALLAX_PATHS.menuThemeFile), { recursive: true })
    await writeFile(
      PARALLAX_PATHS.menuThemeFile,
      JSON.stringify({ theme: dark ? 'dark' : 'light' }, null, 2),
      'utf8',
    )
  } catch {
    // 保存失败不影响当前会话
  }
  return dark ? 'dark' : 'light'
}

const startupAnimations = new Set<StartupAnimation>(['pulse', 'tiles', 'type', 'progress'])

export async function loadStartupAnimation(): Promise<StartupAnimation> {
  try {
    const value = JSON.parse(await readFile(PARALLAX_PATHS.startupAnimationFile, 'utf8')) as { animation?: unknown }
    return typeof value.animation === 'string' && startupAnimations.has(value.animation as StartupAnimation)
      ? value.animation as StartupAnimation
      : 'progress'
  } catch {
    return 'progress'
  }
}

export async function saveStartupAnimation(value: unknown): Promise<StartupAnimation> {
  if (typeof value !== 'string' || !startupAnimations.has(value as StartupAnimation)) {
    throw new TypeError('无效的启动动画')
  }
  await mkdir(dirname(PARALLAX_PATHS.startupAnimationFile), { recursive: true })
  await writeFile(PARALLAX_PATHS.startupAnimationFile, JSON.stringify({ animation: value }, null, 2), 'utf8')
  return value as StartupAnimation
}

function parseMenuLayout(value: unknown): MenuLayout | null {
  if (value === null || typeof value !== 'object') return null
  const ids = (value as {hiddenLeftPanelIds?: unknown}).hiddenLeftPanelIds
  if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => typeof id !== 'string')) return null
  return {hiddenLeftPanelIds: [...new Set(ids)]}
}

export async function loadMenuLayout(): Promise<MenuLayout | null> {
  try {
    return parseMenuLayout(JSON.parse(await readFile(PARALLAX_PATHS.menuLayoutFile, 'utf8')))
  } catch {
    return null
  }
}

export async function saveMenuLayout(value: unknown): Promise<void> {
  const layout = parseMenuLayout(value)
  if (!layout) throw new TypeError('无效的左区布局设置')
  await mkdir(dirname(PARALLAX_PATHS.menuLayoutFile), {recursive: true})
  await writeFile(PARALLAX_PATHS.menuLayoutFile, JSON.stringify(layout, null, 2), 'utf8')
}

const conversationPositions = new Set<ConversationPosition>(['left', 'center', 'right'])

function isConversationPosition(value: unknown): value is ConversationPosition {
  return typeof value === 'string' && conversationPositions.has(value as ConversationPosition)
}

export async function loadConversationPosition(): Promise<ConversationPosition> {
  try {
    const json = JSON.parse(await readFile(PARALLAX_PATHS.conversationPositionFile, 'utf8')) as { position?: unknown }
    return isConversationPosition(json.position) ? json.position : 'center'
  } catch {
    return 'center'
  }
}

export async function saveConversationPosition(position: unknown): Promise<ConversationPosition> {
  if (!isConversationPosition(position)) throw new TypeError('无效的对话卡位置')
  await mkdir(dirname(PARALLAX_PATHS.conversationPositionFile), { recursive: true })
  await writeFile(PARALLAX_PATHS.conversationPositionFile, JSON.stringify({ position }, null, 2), 'utf8')
  return position
}
