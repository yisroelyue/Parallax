import { statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { CliClient } from '../../bot/types.js'
import { CliProcess, CliConnections, cliTurn, cliTimeout, readCliJson, type CliFrame, type CliConnection } from '../../bot/cli-process.js'

interface CodexConnection extends CliConnection {
  initialized: boolean
  threadId?: string
}

/** Codex app-server 的连接归当前 BotManager 所有，正常回合只发送 turn/start。 */
export function createCodexClient(): CliClient {
  const connections = new CliConnections<CodexConnection>()
  return {
    dispose: () => connections.dispose(),
    async run(request) {
      if (!request.prompt.trim()) throw new Error('prompt 不能为空')
      if (!isAbsolute(request.cwd) || !statSync(request.cwd).isDirectory()) throw new Error('cwd 必须是现存目录的绝对路径')
      const cwd = resolve(request.cwd)
      const config = readCliJson(join(request.dataDir, 'config.json'))
      const executable = typeof config.codexPath === 'string' && config.codexPath.trim() ? config.codexPath.trim() : 'codex'
      const sandbox = config.sandbox ?? 'workspace-write'
      if (!['read-only', 'workspace-write'].includes(sandbox)) throw new Error('sandbox 只支持 read-only / workspace-write')
      const model = config.model || undefined
      if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(model))) throw new Error('model 格式不合法')
      const signature = JSON.stringify([executable, sandbox, model])
      const connection = await connections.get(request, signature, () => ({
        process: new CliProcess(executable, ['app-server'], cwd), signature, initialized: false,
      }))
      const transport = connection.process
      let turnId: string | undefined
      let ended = false
      let writes = Promise.resolve()
      let count = 0
      const progress = (text: string) => {
        if (!request.onProgress || count++ >= 500 || request.signal?.aborted) return
        writes = writes.then(() => request.onProgress?.(text.slice(0, 3000))).catch(() => undefined)
      }
      try {
        return await cliTurn(transport, request, cliTimeout(request), async () => {
          if (!connection.initialized) {
            await transport.rpc('initialize', { clientInfo: { name: 'parallax', version: '0.2.0' }, capabilities: {} })
            transport.send({ method: 'initialized', params: {} })
            connection.initialized = true
          }
          if (!connection.threadId) {
            const params = { cwd, approvalPolicy: 'never', sandbox, ...(model ? { model } : {}) }
            const result = await transport.rpc('thread/start', params)
            if (typeof result.thread?.id !== 'string') throw new Error('Codex 未返回会话标识')
            connection.threadId = result.thread.id
          }
          const items = new Map<string, { phase?: string; text: string; sent: number }>()
          const completed: string[] = []
          const earlyFrames: CliFrame[] = []
          let ready = false
          // 审批策略沿用 never；未知服务端请求明确拒绝，避免 CLI 无期限等待宿主。
          const unlisten = transport.listen(frame => {
            if (frame.id === undefined || !frame.method) return
            if (frame.method === 'item/commandExecution/requestApproval' || frame.method === 'item/fileChange/requestApproval') {
              transport.send({ id: frame.id, result: { decision: 'decline' } })
            } else transport.send({ id: frame.id, error: { code: -32601, message: 'Parallax 直连不支持此交互请求' } })
          })
          const waiting = transport.wait<string>(frame => {
            // turn/start 的响应与通知可能同块到达；先取得新 turnId，避免接收上一轮晚到事件。
            if (!ready) {
              if (earlyFrames.length >= 2000) throw new Error('Codex 启动回合时收到过多未关联事件')
              earlyFrames.push(frame)
              return
            }
            const params: CliFrame = frame.params ?? {}
            if (params.threadId !== connection.threadId) return
            const eventTurnId = params.turnId ?? params.turn?.id
            if (turnId && eventTurnId && eventTurnId !== turnId) return
            const item = params.item
            if (frame.method === 'item/started' && item?.type === 'agentMessage') {
              items.set(item.id, { phase: item.phase, text: '', sent: 0 })
            }
            if (frame.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
              const state = items.get(params.itemId) ?? { text: '', sent: 0 }
              state.text += params.delta
              // 已知最终答复可立即展示；无 phase 的旧版在 item/completed 时确认。
              if (state.phase === 'final_answer' && !request.signal?.aborted) {
                if (!state.sent && completed.length) request.onText?.('\n\n')
                request.onText?.(params.delta)
                state.sent += params.delta.length
              }
              items.set(params.itemId, state)
            }
            if (frame.method === 'item/completed' && item?.type === 'agentMessage') {
              const state = items.get(item.id)
              const text = typeof item.text === 'string' ? item.text : state?.text ?? ''
              if ((item.phase ?? state?.phase) === 'commentary') progress(text)
              else {
                if (!request.signal?.aborted) {
                  const prefix = completed.length ? '\n\n' : ''
                  const sent = state?.sent ?? 0
                  if (!sent) request.onText?.(prefix + text)
                  else if (text.startsWith(state!.text)) request.onText?.(text.slice(sent))
                }
                completed.push(text)
              }
            }
            if (frame.method === 'item/started' && item?.type === 'commandExecution') progress(`执行中：${item.command ?? ''}`)
            if (frame.method === 'item/completed' && item?.type === 'commandExecution') progress(`命令结束：${item.command ?? ''}\n${item.aggregatedOutput ?? ''}`)
            if (frame.method === 'item/completed' && item?.type === 'fileChange') progress(`文件变更：${(item.changes ?? []).map((change: CliFrame) => change.path).join('\n')}`)
            if (frame.method !== 'turn/completed') return
            ended = true
            if (params.turn?.status !== 'completed') throw new Error(params.turn?.error?.message ?? (params.turn?.status === 'interrupted' ? '用户取消' : 'Codex 执行失败'))
            return { value: completed.join('\n\n') || '（无输出）' }
          })
          try {
            const started = await transport.rpc('turn/start', { threadId: connection.threadId, input: [{ type: 'text', text: request.prompt, text_elements: [] }] })
            if (typeof started.turn?.id !== 'string') throw new Error('Codex 未返回回合标识')
            turnId = started.turn.id
            ready = true
            for (const frame of earlyFrames) waiting.accept(frame)
            earlyFrames.length = 0
            const text = await waiting.promise
            await writes
            return text
          } finally { waiting.cancel(); unlisten() }
        }, async () => {
          if (!turnId || !connection.threadId) return false
          await transport.rpc('turn/interrupt', { threadId: connection.threadId, turnId })
          return true
        })
      } catch (error) {
        // 初始化或回合启动失败时不留半初始化连接；任务失败与已确认中断可继续复用。
        if (!ended) await transport.close()
        throw error
      }
    },
  }
}
