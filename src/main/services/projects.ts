import { mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join, resolve } from 'node:path'
import {
  isProjectId,
  PROJECT_CONTEXT_MAX_CHARS,
  type Project,
  type ProjectContextBlock,
  type ProjectContextSnapshot,
  type ProjectDirNode,
  type ProjectDirSnapshot,
  type ProjectDraft,
  type ProjectPanelSnapshot,
} from '../../shared/project-protocol'
import { PARALLAX_PATHS, projectContextFile } from '../storage/paths'
import { readJson, readTextStrict, writeJson, writeText } from '../storage/json-store'

/**
 * 项目模型（唯一实现）。
 *
 * - 项目列表持久化在 `~/.parallax/project/projects.json`，重启后保留名称、描述与地址。
 * - 主 Agent 与 Bot 的项目选择只存主进程内存，重启后全部回到「无项目」。
 * - 每个项目的规范／记忆是 `~/.parallax/projects/<projectId>/context.md`，按稳定 id 定位，
 *   改名或改地址都不会挪动文件，也不向项目目录写任何管理文件。
 * - 项目切换由会话宿主统一清空对话；CLI Bot 使用项目地址作为工作目录，不恢复旧会话。
 */

interface ProjectFile {
  version: 1
  projects: Project[]
}

const PROJECT_NAME_MAX_CHARS = 40
const PROJECT_DESCRIPTION_MAX_CHARS = 500
const PROJECT_ADDRESS_MAX_CHARS = 512
/** 单层目录最多返回的条目数：只做浏览，不做全量递归扫描。 */
const DIR_MAX_ENTRIES = 500

/** 实体项目选择（运行时，仅内存，主 Agent 与 Bot 使用不同键）。 */
const selections = new Map<string, string>()
const selectionChanging = new Set<(entityKey: string) => Promise<void>>()

/** 切换项目前由会话宿主取消旧任务并清空会话；无宿主时只更新项目选择。 */
export function onProjectSelectionChanging(listener: (entityKey: string) => Promise<void>): () => void {
  selectionChanging.add(listener)
  return () => { selectionChanging.delete(listener) }
}

async function changeSelection(key: string, id: string | null): Promise<void> {
  if ((selections.get(key) ?? null) === id) return
  for (const listener of selectionChanging) await listener(key)
  if (id) selections.set(key, id)
  else selections.delete(key)
}

function selectionKey(botId?: string): string {
  if (!botId) return 'agent'
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(botId)) throw new Error('Bot 标识无效')
  return `bot:${botId}`
}
/** 串行执行完整的读改写操作，防止并发创建或编辑丢失项目。 */
let mutationQueue: Promise<unknown> = Promise.resolve()

function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutationQueue.then(operation)
  mutationQueue = next.catch(() => undefined)
  return next
}

const listeners = new Set<() => void>()

/** 项目列表或选择变化后的推送订阅（IPC 层转成广播）。 */
export function onProjectsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 推送失败不影响保存结果
    }
  }
}

function normalizeName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error('项目名称不能为空')
  if (name.length > PROJECT_NAME_MAX_CHARS) {
    throw new Error(`项目名称最多 ${PROJECT_NAME_MAX_CHARS} 字（当前 ${name.length}）`)
  }
  return name
}

function normalizeText(value: unknown, max: number, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length > max) throw new Error(`${label}最多 ${max} 字（当前 ${text.length}）`)
  return text
}

function parseDraft(input: unknown): ProjectDraft {
  const value = (input ?? {}) as Record<string, unknown>
  return {
    name: normalizeName(value.name),
    description: normalizeText(value.description, PROJECT_DESCRIPTION_MAX_CHARS, '项目描述'),
    address: normalizeText(value.address, PROJECT_ADDRESS_MAX_CHARS, '项目地址'),
  }
}

function parseProject(value: unknown): Project | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  if (!isProjectId(item.id) || typeof item.name !== 'string' || !item.name.trim()) return null
  return {
    id: item.id,
    name: item.name,
    description: typeof item.description === 'string' ? item.description : '',
    address: typeof item.address === 'string' ? item.address : '',
  }
}

function projectId(): string {
  // 与文件名、路径段都安全的小写 slug；改名不改变它
  return randomUUID().replace(/-/gu, '').slice(0, 16)
}

async function readProjects(): Promise<Project[]> {
  const file = await readJson<ProjectFile>(PARALLAX_PATHS.projectFile)
  if (!file || !Array.isArray(file.projects)) return []
  const seen = new Set<string>()
  const projects: Project[] = []
  for (const raw of file.projects) {
    const project = parseProject(raw)
    if (!project || seen.has(project.id)) continue
    seen.add(project.id)
    projects.push(project)
  }
  return projects
}

function requireProject(projects: Project[], id: string): Project {
  const found = projects.find((item) => item.id === id)
  if (!found) throw new Error(`找不到项目：${id}`)
  return found
}

/** 全量替换落盘；列表小，整份重写比局部改更不容易出错。 */
function persist(projects: Project[]): Promise<void> {
  return writeJson(PARALLAX_PATHS.projectFile, {
    version: 1,
    projects,
  } satisfies ProjectFile)
}

export async function listProjects(): Promise<Project[]> {
  return readProjects()
}

/** 面板投影：项目列表 + 当前实体的选择（botId 缺省表示主 Agent）。 */
export async function projectPanelSnapshot(botId?: string): Promise<ProjectPanelSnapshot> {
  const projects = await readProjects()
  const selected = selectedProjectId(botId)
  return {
    projects,
    // 选择指向的项目被删除后按无项目展示
    selectedProjectId: selected && projects.some((item) => item.id === selected) ? selected : null,
  }
}

export function createProject(input: unknown): Promise<Project> {
  return mutate(() => createProjectRecord(input))
}

async function createProjectRecord(input: unknown): Promise<Project> {
  const draft = parseDraft(input)
  const projects = await readProjects()
  if (projects.some((item) => item.name === draft.name)) throw new Error(`已有同名项目：${draft.name}`)
  const project: Project = { id: projectId(), ...draft }
  // 创建时即建立空的规范／记忆文件，后续查看与编辑始终有明确目标
  const configDir = join(PARALLAX_PATHS.projectsDir, project.id)
  try {
    await mkdir(configDir, { recursive: true })
    await writeText(projectContextFile(project.id), '')
    await persist([...projects, project])
  } catch (error) {
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  notify()
  return project
}

/** 创建空工作目录并复用项目配置；绝不接管已存在的目录。 */
export function createLocalProject(input: unknown, botId?: string): Promise<Project> {
  return mutate(async () => {
    const key = selectionKey(botId)
    const project = await createLocalProjectRecord(input)
    await changeSelection(key, project.id)
    notify()
    return project
  })
}

async function createLocalProjectRecord(input: unknown): Promise<Project> {
  const name = normalizeName(input)
  // 名称必须是单个跨平台可用的目录名，拒绝路径、控制字符及 Windows 保留名。
  if (/[<>:"/\\|?*\u0000-\u001f]/u.test(name) || /[. ]$/u.test(name)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) {
    throw new Error('项目名称不能包含路径、非法文件名字符或系统保留名称')
  }
  const root = resolve(PARALLAX_PATHS.projectWorkspacesDir)
  const address = resolve(root, name)
  if (address === root || resolve(address, '..') !== root) throw new Error('项目目录超出 ParallaxProjects')
  const draft = parseDraft({ name, address })
  if ((await readProjects()).some((item) => item.name === name)) throw new Error(`已有同名项目：${name}`)
  await mkdir(root, { recursive: true })
  try {
    await mkdir(address)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`项目目录已存在：${address}`)
    throw error
  }
  try {
    return await createProjectRecord(draft)
  } catch (error) {
    // 失败只移除本次创建且仍为空的工作目录，保留期间产生的任何用户文件。
    await rmdir(address).catch(() => undefined)
    throw error
  }
}

export function updateProject(id: string, input: unknown): Promise<Project> {
  return mutate(() => updateProjectRecord(id, input))
}

async function updateProjectRecord(id: string, input: unknown): Promise<Project> {
  if (!isProjectId(id)) throw new Error('项目标识无效')
  const draft = parseDraft(input)
  const projects = await readProjects()
  const current = requireProject(projects, id)
  if (projects.some((item) => item.id !== id && item.name === draft.name)) {
    throw new Error(`已有同名项目：${draft.name}`)
  }
  const updated: Project = { ...current, ...draft }
  await persist(projects.map((item) => (item.id === id ? updated : item)))
  notify()
  return updated
}

/** 删除项目：清除相关 Bot 的选择，并删除该项目的规范／记忆文件；不动地址对应的目录。 */
export function deleteProject(id: string): Promise<void> {
  return mutate(() => deleteProjectRecord(id))
}

async function deleteProjectRecord(id: string): Promise<void> {
  if (!isProjectId(id)) throw new Error('项目标识无效')
  const projects = await readProjects()
  requireProject(projects, id)
  await persist(projects.filter((item) => item.id !== id))
  for (const [botId, projectIdValue] of selections) {
    if (projectIdValue === id) await changeSelection(botId, null)
  }
  await rm(join(PARALLAX_PATHS.projectsDir, id), { recursive: true, force: true })
  notify()
}

/** 设置当前实体的项目；botId 缺省表示主 Agent，projectId 传 null 表示「无项目」。 */
export function selectProject(botId: string | undefined, id: unknown): Promise<void> {
  return mutate(async () => {
    const key = selectionKey(botId)
    const next = id === null || id === undefined || id === '' ? null : id
    if (next !== null) {
      if (!isProjectId(next)) throw new Error('项目标识无效')
      requireProject(await readProjects(), next)
    }
    await changeSelection(key, next)
    notify()
  })
}

/** 当前实体的项目 id（botId 缺省表示主 Agent，未选择返回 null）。 */
export function selectedProjectId(botId?: string): string | null {
  return selections.get(selectionKey(botId)) ?? null
}

/** 重启语义：选择全部回到「无项目」（当前由进程生命周期保证，测试可显式清空）。 */
export function clearAllSelections(): void {
  selections.clear()
  notify()
}

export async function readProjectContext(projectIdValue: string): Promise<ProjectContextSnapshot> {
  if (!isProjectId(projectIdValue)) throw new Error('项目标识无效')
  const projects = await readProjects()
  requireProject(projects, projectIdValue)
  const path = projectContextFile(projectIdValue)
  const raw = await readTextStrict(path).catch(() => null)
  const content = raw == null ? '' : stripBom(raw).replace(/\s+$/u, '')
  const updatedAt = raw == null
    ? undefined
    : (await stat(path).catch(() => null))?.mtime.toISOString()
  return {
    projectId: projectIdValue,
    content,
    chars: content.length,
    ...(updatedAt ? { updatedAt } : {}),
    path,
  }
}

export async function saveProjectContext(
  projectIdValue: string,
  content: unknown,
): Promise<ProjectContextSnapshot> {
  if (!isProjectId(projectIdValue)) throw new Error('项目标识无效')
  const projects = await readProjects()
  requireProject(projects, projectIdValue)
  const text = stripBom(typeof content === 'string' ? content : '').replace(/\s+$/u, '')
  if (text.length > PROJECT_CONTEXT_MAX_CHARS) {
    throw new Error(`规范／记忆超过 ${PROJECT_CONTEXT_MAX_CHARS} 字符上限（当前 ${text.length}）`)
  }
  const path = projectContextFile(projectIdValue)
  await mkdir(join(PARALLAX_PATHS.projectsDir, projectIdValue), { recursive: true })
  // 允许清空，但与「文件不存在」区分：始终保留一个空文件
  await writeText(path, text ? `${text}\n` : '')
  return readProjectContext(projectIdValue)
}

function stripBom(value: string): string {
  return value.replace(/^\uFEFF/u, '')
}

/**
 * 读取项目地址的某一层目录。`relative` 为空时读地址根层；
 * 只按需展开一层，不递归扫描整个项目。
 */
export async function readProjectDir(address: unknown, relative?: unknown): Promise<ProjectDirSnapshot> {
  const raw = typeof address === 'string' ? address.trim() : ''
  const addressText = raw
  if (!raw) return { status: 'empty', address: addressText, nodes: [], message: '未设置目录地址' }
  if (!isAbsolute(raw)) {
    return { status: 'invalid', address: addressText, nodes: [], message: '地址不是绝对路径' }
  }
  const root = resolve(raw)
  const relativePath = typeof relative === 'string' ? relative.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '') : ''
  if (relativePath.split('/').some((segment) => segment === '..')) {
    return { status: 'invalid', address: addressText, nodes: [], message: '子路径无效' }
  }
  const target = relativePath ? resolve(root, relativePath) : root
  // 子路径必须仍在地址根目录内
  if (target !== root && !target.startsWith(`${root}${process.platform === 'win32' ? '\\' : '/'}`)) {
    return { status: 'invalid', address: addressText, nodes: [], message: '子路径超出项目目录' }
  }

  let info
  try {
    info = await stat(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'invalid', address: addressText, nodes: [], message: '路径不存在' }
    }
    return { status: 'error', address: addressText, nodes: [], message: errorText(error) }
  }
  if (!info.isDirectory()) {
    return { status: 'invalid', address: addressText, nodes: [], message: '地址指向的是文件，不是目录' }
  }

  try {
    const entries = await readdir(target, { withFileTypes: true })
    const nodes: ProjectDirNode[] = entries
      .filter((entry) => entry.isDirectory() || entry.isFile())
      .filter((entry) => !entry.name.startsWith('.'))
      .slice(0, DIR_MAX_ENTRIES)
      .map((entry) => ({
        name: entry.name,
        path: relativePath ? `${relativePath}/${entry.name}` : entry.name,
        kind: entry.isDirectory() ? 'directory' as const : 'file' as const,
      }))
      .sort((a, b) => {
        // 目录在前，同类按名称（忽略大小写）排序
        if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
        return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' })
      })
    return { status: 'ok', address: addressText, nodes }
  } catch (error) {
    return { status: 'error', address: addressText, nodes: [], message: errorText(error) }
  }
}

/** 用系统文件管理器打开项目地址；不存在或不是目录时返回 false。 */
export async function openProjectDir(address: unknown): Promise<boolean> {
  const raw = typeof address === 'string' ? address.trim() : ''
  if (!raw || !isAbsolute(raw)) return false
  try {
    const info = await stat(raw)
    if (!info.isDirectory()) return false
    // electron 只在真正打开时按需加载：本模块同时被确定性测试与 Agent 运行时引用，不能有静态 electron 依赖
    const { shell } = await import('electron')
    return (await shell.openPath(resolve(raw))) === ''
  } catch {
    return false
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code ? `${code}: ${error.message}` : error.message
  }
  return String(error)
}

/**
 * 项目块的唯一构造方法：Agent／Bot 执行与「查看上下文」共用，避免两处拼装出现差异。
 * 无选择、项目已被删除或资料全空时返回 null（不注入该块）。
 */
export async function buildProjectBlock(botId?: string): Promise<ProjectContextBlock | null> {
  const id = selectedProjectId(botId)
  if (!id) return null
  const projects = await readProjects()
  const project = projects.find((item) => item.id === id)
  if (!project) return null
  const context = await readTextStrict(projectContextFile(project.id))
    .then((raw) => (raw == null ? '' : stripBom(raw).replace(/\s+$/u, '')))
    .catch(() => '')
  return {
    projectId: project.id,
    name: project.name,
    description: project.description,
    address: project.address,
    context,
  }
}

/** 把项目块渲染成注入 system 提示词的文本；字段为空时省略对应行。 */
export function formatProjectBlock(block: ProjectContextBlock): string {
  const lines = ['当前项目', `名称：${block.name}`]
  if (block.description) lines.push(`描述：${block.description}`)
  if (block.address) lines.push(`地址：${block.address}`)
  if (block.context.trim()) {
    lines.push('', '项目规范／记忆：', block.context.trim())
  }
  return lines.join('\n')
}

/** 为目录节点拼出绝对路径（「打开目录」与文件管理器定位用）。 */
export function projectNodePath(address: string, node: ProjectDirNode): string {
  const raw = address.trim()
  if (!raw || !isAbsolute(raw)) return ''
  return join(resolve(raw), node.path)
}

/** 目录地址的展示名（最后一段），地址无效时回退原文本。 */
export function projectAddressLabel(address: string): string {
  const raw = address.trim()
  if (!raw) return ''
  return basename(raw.replace(/[\\/]+$/u, '')) || raw
}
