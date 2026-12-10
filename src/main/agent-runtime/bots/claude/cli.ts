import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { CliClient } from '../../bot/types.js'
import { CliProcess, CliConnections, cliTurn, cliTimeout, readCliJson, type CliConnection, type CliFrame } from '../../bot/cli-process.js'

interface ClaudeConnection extends CliConnection { sessionId?: string }

/** Claude 双向 stream-json：stdin 跨回合保持打开，每条 user 消息是一轮输入。 */
export function createClaudeClient(): CliClient {
  const connections = new CliConnections<ClaudeConnection>()
  return {
    dispose: () => connections.dispose(),
    async run(request) {
      if (!request.prompt.trim()) throw new Error('prompt 不能为空')
      if (!isAbsolute(request.cwd) || !statSync(request.cwd).isDirectory()) throw new Error('cwd 必须是现存目录的绝对路径')
      const cwd = resolve(request.cwd)
      const config = readCliJson(join(request.dataDir, 'config.json'))
      const executable = typeof config.claudePath === 'string' && config.claudePath.trim() ? config.claudePath.trim() : 'claude'
      const permissionMode = config.permissionMode ?? 'acceptEdits'
      if (!['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(permissionMode)) throw new Error('Claude 权限模式无效')
      const model = config.model || undefined
      if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(model))) throw new Error('model 格式不合法')
      const signature = JSON.stringify([executable, permissionMode, model])
      const connection = await connections.get(request, signature, () => {
        const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', permissionMode]
        if (model) args.push('--model', model)
        return { process: new CliProcess(executable, args, cwd), signature }
      })
      const transport = connection.process
      let submitted = false
      let ended = false
      try { return await cliTurn(transport, request, cliTimeout(request), async () => {
        let text = ''
        const messages: string[] = []
        const waiting = transport.wait<string>(frame => {
          if (frame.parent_tool_use_id) return
          if (frame.type === 'control_request') {
            // 与原非交互模式保持一致：不自动批准额外权限，也不生成 Parallax 工具卡片。
            const response: CliFrame = frame.request?.subtype === 'can_use_tool'
              ? { subtype: 'success', request_id: frame.request_id, response: { behavior: 'deny', message: 'Parallax 非交互直连不提供额外授权' } }
              : { subtype: 'error', request_id: frame.request_id, error: 'Parallax 不支持此控制请求' }
            transport.send({ type: 'control_response', response })
          }
          if (typeof frame.session_id === 'string') connection.sessionId = frame.session_id
          if (frame.type === 'stream_event' && frame.event?.type === 'content_block_delta' && frame.event.delta?.type === 'text_delta') {
            const delta = frame.event.delta.text
            if (typeof delta === 'string') { text += delta; if (!request.signal?.aborted) request.onText?.(delta) }
          }
          if (frame.type === 'assistant' && Array.isArray(frame.message?.content)) {
            messages.push(frame.message.content.filter((block: CliFrame) => block.type === 'text').map((block: CliFrame) => block.text).join(''))
          }
          if (frame.type !== 'result') return
          ended = true
          if (frame.is_error || (frame.subtype && frame.subtype !== 'success')) throw new Error(frame.result || frame.errors?.join('\n') || 'Claude 执行失败')
          const result = typeof frame.result === 'string' ? frame.result : messages.at(-1) || text || '（无输出）'
          if (!request.signal?.aborted && result.startsWith(text)) request.onText?.(result.slice(text.length))
          return { value: result }
        })
        try {
          transport.send({ type: 'user', uuid: randomUUID(), session_id: connection.sessionId ?? '', message: { role: 'user', content: request.prompt }, parent_tool_use_id: null })
          submitted = true
          return await waiting.promise
        } finally { waiting.cancel() }
      }, async () => {
        if (!submitted) return false
        transport.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
        return true
      }) } catch (error) {
        if (!ended) await transport.close()
        throw error
      }
    },
  }
}
