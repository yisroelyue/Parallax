import { powerMonitor } from 'electron'
import type { AgentClientMessage, AgentServerMessage } from '../../shared/agent-protocol'
import { IPC } from '../../shared/channels'
import type { ContextSnapshot, RuntimeStatus, TraceRecord } from '../../shared/types'
import type { EntitySessionSnapshot, SessionLogEntry, SessionSummary } from '../../shared/session'
import { broadcast } from '../windows/manager'
import { createAgentService, type AgentService } from '../agent-runtime/service'
import type { LlmConfig } from '../agent-runtime/llm/client'
import { loadPersonality } from './preferences'
import { loadSettings } from './settings'
import { recordCreate, recordDelete, recordEdit } from './undo'
import { onBotRulesChanged } from './bots'

/**
 * Agent 宿主：agent-runtime 源码已并入主进程，启动时直接调用 `createAgentService`。
 * 事件经 `agent:event` 广播给所有窗口；会话快照/清空走 IPC 查询。
 */

let service: AgentService | null = null
let status: RuntimeStatus = { state: 'stopped', pid: process.pid }

const listeners = new Set<(value: RuntimeStatus) => void>()
const agentEventListeners = new Set<(message: AgentServerMessage) => void>()

onBotRulesChanged((snapshot) => broadcast(IPC.botsRulesChanged, snapshot))

let powerWired = false
function wirePowerMonitor(): void {
  if (powerWired) return
  powerWired = true
  try {
    powerMonitor.on('resume', () => { service?.recheckSchedule() })
  } catch {
    // 无 GUI 的测试环境没有电源事件
  }
}

function setStatus(next: Partial<RuntimeStatus>): RuntimeStatus {
  status = { ...status, ...next }
  for (const listener of listeners) listener(status)
  return status
}

export function onAgentEvent(listener: (message: AgentServerMessage) => void): () => void {
  agentEventListeners.add(listener)
  return () => agentEventListeners.delete(listener)
}

export function getRuntimeStatus(): RuntimeStatus {
  return status
}

export function onRuntimeStatus(listener: (value: RuntimeStatus) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function ensureAgentStarted(): Promise<RuntimeStatus> {
  if (service) return status
  setStatus({ state: 'starting', message: undefined })
  try {
    service = createAgentService({
      onEvent: (message) => {
        broadcast(IPC.agentEvent, message)
        for (const listener of agentEventListeners) listener(message)
      },
      fileUndo: { recordEdit, recordCreate, recordDelete },
      getLlmConfig: currentLlmConfig,
    })
    wirePowerMonitor()
    return setStatus({ state: 'running', pid: process.pid, message: undefined })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    service = null
    return setStatus({ state: 'error', pid: null, message })
  }
}

async function buildLlmConfig(): Promise<LlmConfig> {
  const settings = await loadSettings()
  const profile =
    settings.profiles.find((item) => item.id === settings.activeProfileId) ??
    settings.profiles[0]
  const personality = await loadPersonality()
  return {
    url: profile?.baseUrl.trim() ?? '',
    apiKey: profile?.apiKey ?? '',
    model: profile?.model.trim() ?? '',
    platform: profile?.protocol ?? 'openai',
    systemPrompt: settings.agentSystemPrompt,
    usageRules: settings.agentUsageRules,
    personality,
  }
}

/** 当前主模型配置；未配置完整时返回 null，供 Bot/自动回合延后重试。 */
export async function currentLlmConfig(): Promise<LlmConfig | null> {
  const config = await buildLlmConfig()
  return config.url && config.apiKey && config.model ? config : null
}

async function withLlmConfig(message: AgentClientMessage): Promise<AgentClientMessage> {
  if (message.type !== 'chat.start' && message.type !== 'agent.compact') return message
  const llm = await buildLlmConfig()
  if (message.type === 'chat.start') {
    return { ...message, payload: { ...message.payload, llm } }
  }
  return { ...message, payload: { ...(message.payload ?? {}), llm } }
}

export async function sendToAgent(message: AgentClientMessage): Promise<void> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  service.send(await withLlmConfig(message))
}

/** 会话快照：任意实体。 */
export async function getSessionSnapshot(entityKey: string): Promise<EntitySessionSnapshot> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.sessionSnapshot(entityKey)
}

export async function listSessions(): Promise<SessionSummary[]> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.listSessions()
}

export async function listAgentHistory() {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.agentHistory()
}

export async function restoreAgentHistory(sessionId: string) {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  await service.restoreAgentSession(sessionId)
}

export async function prepareBotExecution(botId: string, title: string) {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.prepareBot(botId, title)
}

export async function listTasks() {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.listTasks()
}

export async function deleteTask(taskId: string): Promise<void> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  await service.deleteTask(taskId)
}

export async function readSessionTrace(entityKey: string): Promise<TraceRecord[]> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.readTrace(entityKey)
}

export async function readSessionLogs(entityKey: string, limit?: number): Promise<SessionLogEntry[]> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.readLogs(entityKey, limit)
}

/** 清空会话：旧目录保留，立即新建一个时间戳目录。 */
export async function clearEntitySession(entityKey: string): Promise<string> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.clearSession(entityKey)
}

/** 指定实体上下文投影：输入坞「查看当前上下文」的唯一数据入口。 */
export async function getSessionContext(entityKey: string): Promise<ContextSnapshot> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.contextSnapshot(entityKey)
}

/** 旁路分析与正常回合各自持有取消信号。 */
export async function analyzeSelection(entityKey: string, text: string, signal: AbortSignal, question?: string): Promise<string> {
  const current = await ensureAgentStarted()
  if (!service) throw new Error(current.message ?? 'Agent 服务不可用')
  return service.analyzeSelection(entityKey, text, signal, question)
}

export async function stopRuntime(): Promise<void> {
  const target = service
  service = null
  try {
    await target?.dispose()
  } catch {
    // 清理失败不阻断应用退出
  }
  setStatus({ state: 'stopped', pid: null, message: undefined })
}

export async function restartRuntime(): Promise<RuntimeStatus> {
  await stopRuntime()
  return ensureAgentStarted()
}
