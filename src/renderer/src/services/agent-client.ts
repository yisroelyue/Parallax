import {
  AGENT_TERMINAL_EVENTS,
  type AgentAttachmentPayload,
  type AgentClientMessage,
  type AgentQuestion,
  type AgentServerMessage,
} from '@shared/agent-protocol'
import type { BotCard } from '@shared/bot-protocol'

/**
 * 渲染层 Agent 客户端：主进程内嵌 runtime，渲染进程只经 IPC 收发 JSON。
 * sessionId 统一是实体 key（agent / bot:<id>）。
 */

export type AgentStreamEvent =
  | { type: 'token'; text: string }
  | { type: 'round'; round: number }
  | { type: 'question'; questionId: string; questions: AgentQuestion[] }
  | {
      type: 'tool'
      id: string
      name: string
      running: boolean
      error: boolean
      details?: unknown
      changes?: unknown
    }
  | { type: 'done'; content: string }
  | { type: 'cancelled' }

export interface ChatStreamOptions {
  mode?: string
  clientMessageId?: string
  attachments?: AgentAttachmentPayload[]
  onEvent?: (event: AgentServerMessage) => void
}

const REQUEST_TIMEOUT_MS = 5 * 60 * 1000

function newRequestId(): string {
  return `req-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
}

/** 简单的异步事件队列：把推送事件转成 AsyncIterable。 */
class EventQueue<T> {
  private items: T[] = []
  private waiters: Array<{
    resolve: (value: IteratorResult<T>) => void
    reject: (error: unknown) => void
  }> = []
  private closed = false
  private failure: unknown = null

  push(item: T): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve({ value: item, done: false })
    else this.items.push(item)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ value: undefined as never, done: true })
    }
  }

  fail(error: unknown): void {
    if (this.closed) return
    this.failure = error
    this.closed = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(error)
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
    while (true) {
      const item = this.items.shift()
      if (item !== undefined) {
        yield item
        continue
      }
      if (this.failure !== null) throw this.failure
      if (this.closed) return
      const result = await new Promise<IteratorResult<T>>((resolve, reject) =>
        this.waiters.push({ resolve, reject }),
      )
      if (result.done) return
      yield result.value
    }
  }
}

class AgentClient {
  private handlers = new Map<string, (message: AgentServerMessage) => void>()
  private serverListeners = new Set<(message: AgentServerMessage) => void>()
  private active = new Map<string, string>()
  private subscribed = false

  private ensureSubscribed(): void {
    if (this.subscribed) return
    this.subscribed = true
    window.parallax.agent.onEvent((message) => {
      const handler = message.requestId ? this.handlers.get(message.requestId) : undefined
      if (handler) handler(message)
      // 全局事件及没有渲染层请求订阅者的后台回合事件交给会话视图。
      if (!message.requestId || !handler) {
        for (const listener of this.serverListeners) listener(message)
      }
    })
  }

  /** runtime 主动推送的事件（无 requestId）。 */
  onServerEvent(listener: (message: AgentServerMessage) => void): () => void {
    this.ensureSubscribed()
    this.serverListeners.add(listener)
    return () => this.serverListeners.delete(listener)
  }

  private async send(message: AgentClientMessage): Promise<void> {
    this.ensureSubscribed()
    await window.parallax.agent.send(message)
  }

  private addHandler(
    requestId: string,
    handler: (message: AgentServerMessage) => void,
  ): () => void {
    this.handlers.set(requestId, handler)
    return () => {
      if (this.handlers.get(requestId) === handler) this.handlers.delete(requestId)
    }
  }

  private async request(
    type: string,
    payload: Record<string, unknown>,
    sessionId: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<AgentServerMessage> {
    const requestId = newRequestId()
    return new Promise<AgentServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error('Agent request timed out'))
      }, timeoutMs)
      const off = this.addHandler(requestId, (message) => {
        if (!AGENT_TERMINAL_EVENTS.has(message.type)) return
        clearTimeout(timer)
        off()
        if (message.type === 'agent.error') {
          reject(new Error(message.error?.message ?? 'Agent error'))
        } else {
          resolve(message)
        }
      })
      void this.send({
        type,
        requestId,
        sessionId,
        payload,
      } as AgentClientMessage).catch((error: unknown) => {
        clearTimeout(timer)
        off()
        reject(error)
      })
    })
  }

  cancelCurrent(entityKey: string): void {
    // 后台通知回合没有渲染层请求 id，由主进程按实体取消。
    const requestId = this.active.get(entityKey) ?? newRequestId()
    void this.send({ type: 'chat.cancel', requestId, sessionId: entityKey }).catch(() => {
      // 取消失败（runtime 未就绪）时静默
    })
  }

  listBots(): Promise<BotCard[]> {
    return window.parallax.bots.list()
  }

  /** 非流式聊天：只返回最终内容。 */
  async chat(
    entityKey: string,
    text: string,
    options: Omit<ChatStreamOptions, 'onEvent'> = {},
  ): Promise<string> {
    const result = await this.request(
      'chat.start',
      {
        message: text,
        mode: options.mode ?? 'auto',
        ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
        ...(options.attachments?.length ? { attachments: options.attachments } : {}),
      },
      entityKey,
    )
    return String((result.payload as { content?: unknown } | undefined)?.content ?? '')
  }

  /**
   * 流式聊天：逐条产出 token / 工具 / 提问事件，结束时产出 done。
   * 调用方用 `for await` 消费；中途 `cancelCurrent` 会关闭事件流。
   */
  async *chatStream(
    entityKey: string,
    text: string,
    options: ChatStreamOptions = {},
  ): AsyncGenerator<AgentStreamEvent> {
    const requestId = newRequestId()
    this.active.set(entityKey, requestId)

    const queue = new EventQueue<AgentStreamEvent>()
    const off = this.addHandler(requestId, (event) => {
      options.onEvent?.(event)
      const payload = event.payload ?? {}
      switch (event.type) {
        case 'agent.token':
          queue.push({ type: 'token', text: String(payload.text ?? '') })
          break
        case 'agent.round':
          queue.push({ type: 'round', round: Number(payload.round ?? 0) })
          break
        case 'step.start':
          queue.push({ type: 'round', round: Number(payload.step ?? 0) })
          break
        case 'session.question':
        case 'user.question':
          queue.push({
            type: 'question',
            questionId: String(payload.questionId ?? ''),
            questions: Array.isArray(payload.questions) ? (payload.questions as AgentQuestion[]) : [],
          })
          break
        case 'tool.start':
          queue.push({
            type: 'tool',
            id: String(payload.id ?? ''),
            name: String(payload.name ?? 'tool'),
            running: true,
            error: false,
            details: payload.details ?? payload.arguments,
          })
          break
        case 'tool.result':
          queue.push({
            type: 'tool',
            id: String(payload.id ?? ''),
            name: String(payload.name ?? 'tool'),
            running: false,
            error: false,
            details: payload.details ?? payload.output,
            changes: payload.changes,
          })
          break
        case 'tool.error':
          queue.push({
            type: 'tool',
            id: String(payload.id ?? ''),
            name: String(payload.name ?? 'tool'),
            running: false,
            error: true,
            details: payload.message,
          })
          break
        case 'agent.done':
          queue.push({ type: 'done', content: String(payload.content ?? '') })
          queue.close()
          break
        case 'agent.error':
          queue.fail(new Error(event.error?.message ?? 'Agent error'))
          break
        case 'agent.cancelled':
          // 先产出取消标记再收流：调用方据此显示「用户已取消」（不是失败）。
          queue.push({ type: 'cancelled' })
          queue.close()
          break
        default:
          break
      }
    })

    try {
      await this.send({
        type: 'chat.start',
        requestId,
        sessionId: entityKey,
        payload: {
          message: text,
          mode: options.mode ?? 'auto',
          ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
          ...(options.attachments?.length ? { attachments: options.attachments } : {}),
        },
      })
      yield* queue
    } finally {
      off()
      if (this.active.get(entityKey) === requestId) this.active.delete(entityKey)
    }
  }

  answerQuestion(entityKey: string, questionId: string, answers: string[][]): void {
    const plainAnswers = Array.from(answers, (row) => Array.from(row, (value) => String(value)))
    void this.send({
      type: 'user.answer',
      requestId: newRequestId(),
      sessionId: entityKey,
      payload: { questionId, answers: plainAnswers },
    }).catch(() => {
      // 提问已失效或 Agent 服务不可用时静默。
    })
  }

  /** 用户不回答（Esc 关闭提问卡）：终止提问方的本轮，而非提交空答案。 */
  cancelQuestion(entityKey: string, questionId: string): void {
    void this.send({
      type: 'question.cancel',
      requestId: newRequestId(),
      sessionId: entityKey,
      payload: { questionId },
    }).catch(() => {
      // 提问已失效或 Agent 服务不可用时静默。
    })
  }

  async resetConversation(entityKey: string): Promise<void> {
    try {
      await this.send({
        type: 'session.reset',
        requestId: newRequestId(),
        sessionId: entityKey,
      })
    } catch {
      // 会话不存在时静默
    }
  }

  async compact(): Promise<string> {
    const result = await this.request('agent.compact', {}, 'agent')
    return String((result.payload as { content?: unknown } | undefined)?.content ?? '')
  }

  async status(): Promise<Record<string, unknown>> {
    const result = await this.request('session.stats', {}, 'agent')
    return (result.payload ?? {}) as Record<string, unknown>
  }

  async tools(): Promise<unknown[]> {
    const result = await this.request('tools.list', {}, 'agent')
    const tools = (result.payload as { tools?: unknown } | undefined)?.tools
    return Array.isArray(tools) ? tools : []
  }
}

export const agentClient = new AgentClient()
