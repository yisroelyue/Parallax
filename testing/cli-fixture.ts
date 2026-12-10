import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 双向协议替身：真实启动子进程，记录 PID、启动参数和每轮输入，不调用模型。 */
export async function createCliFixture(dataDir: string, botId: string) {
  await mkdir(dataDir, { recursive: true })
  const capturePath = join(dataDir, 'capture.json')
  const journalPath = join(dataDir, 'journal.jsonl')
  const script = join(dataDir, 'fake.cjs')
  await writeFile(script, String.raw`
const fs = require('node:fs')
const readline = require('node:readline')
const bot = ${JSON.stringify(botId)}
const capturePath = ${JSON.stringify(capturePath)}
const journal = event => fs.appendFileSync(${JSON.stringify(journalPath)}, JSON.stringify({ ...event, pid: process.pid, cwd: process.cwd() }) + '\n')
const emit = event => process.stdout.write(JSON.stringify(event) + '\n')
let sessionId = 'session-' + process.pid
let turn = 0
let timer
let active
journal({ type: 'spawn', args: process.argv.slice(2) })
const done = interrupted => {
  if (!active) return
  clearTimeout(timer)
  const { turnId, prompt } = active
  active = null
  if (interrupted) {
    if (bot === 'codex') emit({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: turnId, status: 'interrupted' } } })
    else emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '用户取消', session_id: sessionId })
    return
  }
  const result = '完整答复\n\n**中文结果**'
  if (prompt === '失败') {
    if (bot === 'codex') emit({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: turnId, status: 'failed', error: { message: '测试失败' } } } })
    else emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '测试失败', session_id: sessionId })
    return
  }
  if (bot === 'codex') {
    emit({ method: 'item/agentMessage/delta', params: { threadId: sessionId, turnId, itemId: 'final', delta: result.slice(4) } })
    emit({ method: 'item/completed', params: { threadId: sessionId, turnId, item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: result } } })
    emit({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: turnId, status: 'completed' } } })
  } else {
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: result.slice(4) } } })
    emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text: result }] } })
    emit({ type: 'result', subtype: 'success', is_error: false, result, session_id: sessionId })
  }
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line)
  journal(frame)
  if (frame.method === 'initialize') { emit({ id: frame.id, result: {} }); return }
  if (frame.method === 'initialized') return
  if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
    if (frame.params.threadId) sessionId = frame.params.threadId
    emit({ id: frame.id, result: { thread: { id: sessionId } } }); return
  }
  if (frame.method === 'turn/interrupt' || frame.request?.subtype === 'interrupt') {
    if (active?.prompt === '不响应中断') return
    done(true)
    if (frame.method) emit({ id: frame.id, result: {} })
    else emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
    return
  }
  if (frame.method !== 'turn/start' && frame.type !== 'user') return
  if (bot === 'claude' && process.argv.includes('missing-session')) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'No conversation found with session ID missing-session' })
    return
  }
  const prompt = frame.method ? frame.params.input[0].text : frame.message.content
  if (bot === 'claude') {
    const index = process.argv.indexOf('--resume')
    if (index >= 0) sessionId = process.argv[index + 1]
  }
  fs.writeFileSync(capturePath, JSON.stringify({ prompt, cwd: process.cwd(), pid: process.pid, args: process.argv.slice(2) }))
  if (prompt === '崩溃') { process.exit(2); return }
  const turnId = 'turn-' + ++turn
  active = { prompt, turnId }
  if (bot === 'codex') {
    if (turn > 1) emit({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: 'turn-' + (turn - 1), status: 'completed' } } })
    emit({ id: frame.id, result: { turn: { id: turnId } } })
    emit({ method: 'turn/started', params: { threadId: sessionId, turn: { id: turnId } } })
    emit({ method: 'item/completed', params: { threadId: sessionId, turnId, item: { id: 'note', type: 'agentMessage', phase: 'commentary', text: '正在检查中文项目' } } })
    emit({ method: 'item/started', params: { threadId: sessionId, turnId, item: { id: 'final', type: 'agentMessage', phase: 'final_answer' } } })
    const bytes = Buffer.from(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: sessionId, turnId, itemId: 'final', delta: '完整答复' } }) + '\n')
    const split = bytes.indexOf(Buffer.from('完整')) + 1
    process.stdout.write(bytes.subarray(0, split))
    process.stdout.write(bytes.subarray(split))
  } else {
    emit({ type: 'system', subtype: 'init', session_id: sessionId })
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '完整答复' } } })
  }
  if (prompt === '等待取消' || prompt === '不响应中断') return
  if (prompt === '流式过程') {
    const poll = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(join(dataDir, 'stream-received'))})) return
      clearInterval(poll); done(false)
    }, 10)
    return
  }
  timer = setTimeout(() => done(false), 20)
})
`, 'utf8')
  const launcher = join(dataDir, process.platform === 'win32' ? 'fake.cmd' : 'fake')
  await writeFile(launcher, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { encoding: 'utf8', mode: 0o700 })
  await writeFile(join(dataDir, 'config.json'), JSON.stringify({ [`${botId}Path`]: launcher }), 'utf8')
  return {
    launcher,
    capture: async () => JSON.parse(await readFile(capturePath, 'utf8')) as { prompt: string; cwd: string; pid: number; args: string[] },
    journal: async () => (await readFile(journalPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, any>),
  }
}
