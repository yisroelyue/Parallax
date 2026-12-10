import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { CliRequest } from './types.js'

/** 外部 CLI 协议在各自适配器内解释，不进入 Parallax 的消息协议。 */
export type CliFrame = Record<string, any>

export function readCliJson(path: string): CliFrame {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

/** 保持 stdin 打开；以 JSON 行通信，统一处理中文跨块、退出及进程树回收。 */
export class CliProcess {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly listeners = new Set<(frame: CliFrame) => void>()
  private readonly failures = new Set<(error: Error) => void>()
  private sequence = 0
  private tail = ''
  private stderr = ''
  private failure?: Error
  private closing?: Promise<void>
  private readonly exited: Promise<void>
  private didExit = false

  constructor(executable: string, args: string[], cwd: string) {
    if (!executable.trim() || /["&|<>^%!\r\n]/.test(executable)) throw new Error('CLI 路径含不允许的字符')
    const windows = process.platform === 'win32'
    this.child = spawn(windows ? `"${executable}"` : executable, args, { cwd, shell: windows, windowsHide: true })
    this.exited = new Promise(done => this.child.once('close', () => { this.didExit = true; done() }))
    const decoder = new StringDecoder('utf8')
    this.child.stdout.on('data', chunk => this.consume(decoder.write(chunk)))
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString('utf8')).slice(-8192) })
    this.child.stdin.on('error', error => this.fail(new Error(`CLI 输入失败：${error.message}`)))
    this.child.on('error', error => this.fail(new Error(`无法启动 CLI：${error.message}`)))
    this.child.on('close', code => {
      this.consume(decoder.end())
      if (this.tail.trim()) this.line(this.tail)
      this.fail(new Error(`CLI 进程已退出（${code}）${this.stderr ? `：${this.stderr}` : ''}`))
    })
  }

  get alive(): boolean { return !this.failure }

  private consume(text: string): void {
    this.tail += text
    let end: number
    while ((end = this.tail.indexOf('\n')) >= 0) {
      const line = this.tail.slice(0, end)
      this.tail = this.tail.slice(end + 1)
      if (line.length > 4 * 1024 * 1024) { void this.close(new Error('CLI 协议行超过 4MB')); return }
      this.line(line)
    }
    if (this.tail.length > 4 * 1024 * 1024) void this.close(new Error('CLI 协议行超过 4MB'))
  }

  private line(line: string): void {
    let frame: CliFrame
    try { frame = JSON.parse(line) } catch { return }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return
    for (const listener of [...this.listeners]) {
      try { listener(frame) } catch (error) {
        void this.close(error instanceof Error ? error : new Error(String(error)))
        return
      }
    }
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    for (const reject of [...this.failures]) reject(error)
    this.listeners.clear()
    this.failures.clear()
  }

  listen(listener: (frame: CliFrame) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  send(frame: CliFrame): void {
    if (this.failure) throw this.failure
    this.child.stdin.write(`${JSON.stringify(frame)}\n`)
  }

  wait<T>(receive: (frame: CliFrame) => { value: T } | undefined): { promise: Promise<T>; cancel: () => void; accept: (frame: CliFrame) => void } {
    let clean = () => undefined
    let accept: (frame: CliFrame) => void = () => undefined
    let settled = false
    const promise = new Promise<T>((resolveWait, reject) => {
      if (this.failure) { reject(this.failure); return }
      const listener = (frame: CliFrame) => {
        if (settled) return
        try {
          const result = receive(frame)
          if (result) { clean(); resolveWait(result.value) }
        } catch (error) { clean(); reject(error) }
      }
      const fail = (error: Error) => { clean(); reject(error) }
      clean = () => { settled = true; this.listeners.delete(listener); this.failures.delete(fail) }
      accept = listener
      this.listeners.add(listener)
      this.failures.add(fail)
    })
    // 写入或握手先失败时，未被消费的等待器也必须有拒绝处理。
    void promise.catch(() => undefined)
    return { promise, cancel: clean, accept: frame => accept(frame) }
  }

  async rpc(method: string, params: CliFrame): Promise<CliFrame> {
    const id = ++this.sequence
    const waiting = this.wait<CliFrame>(frame => {
      if (frame.id !== id || frame.method) return
      if (frame.error) throw new Error(frame.error.message ?? 'Codex 协议请求失败')
      return { value: frame.result ?? {} }
    })
    try { this.send({ id, method, params }); return await waiting.promise } finally { waiting.cancel() }
  }

  close(reason = new Error('CLI 连接已关闭')): Promise<void> {
    if (this.closing) return this.closing
    this.fail(reason)
    this.closing = (async () => {
      if (!this.didExit) {
        if (process.platform === 'win32' && this.child.pid) {
          const killer = spawn('taskkill', ['/pid', String(this.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          killer.on('error', () => this.child.kill())
          killer.on('close', code => { if (code !== 0) this.child.kill() })
        } else this.child.kill('SIGKILL')
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([this.exited, new Promise<void>(done => { timer = setTimeout(done, 2000) })])
        clearTimeout(timer)
        if (!this.didExit) this.child.kill()
      }
      this.child.stdin.destroy()
      this.child.stdout.destroy()
      this.child.stderr.destroy()
      this.child.unref()
    })()
    return this.closing
  }
}

/** 正常回合不关闭连接；取消先发协议中断，未确认结束时才终止进程。 */
export async function cliTurn<T>(process: CliProcess, request: CliRequest, timeoutMs: number, work: () => Promise<T>, interrupt: () => Promise<boolean>): Promise<T> {
  let stopped: Error | undefined
  let fallback: ReturnType<typeof setTimeout> | undefined
  const stop = (reason: Error) => {
    if (stopped) return
    stopped = reason
    fallback = setTimeout(() => { void process.close(reason) }, 2000)
    void interrupt().then(sent => { if (!sent) void process.close(reason) }, () => process.close(reason))
  }
  const abort = () => stop(request.signal?.reason instanceof Error ? request.signal.reason : new Error('用户取消'))
  const timer = setTimeout(() => stop(new Error(`CLI 执行超时（${Math.round(timeoutMs / 1000)}s）`)), timeoutMs)
  request.signal?.addEventListener('abort', abort, { once: true })
  try {
    request.signal?.throwIfAborted()
    const result = await work()
    if (stopped) throw stopped
    return result
  } catch (error) {
    throw stopped ?? error
  } finally {
    clearTimeout(timer)
    clearTimeout(fallback)
    request.signal?.removeEventListener('abort', abort)
  }
}

export interface CliConnection { process: CliProcess; signature: string }

export function cliTimeout(request: CliRequest): number {
  const value = Number(request.timeoutMs)
  return Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 540_000) : 300_000
}

/** 只保留当前目录的常驻连接；目录或配置变化后直接新建，不恢复旧会话。 */
export class CliConnections<T extends CliConnection> {
  private current?: { key: string; connection: T }
  private disposed = false

  async get(request: CliRequest, signature: string, create: () => T): Promise<T> {
    if (this.disposed) throw new Error('CLI 客户端已关闭')
    request.signal?.throwIfAborted()
    const key = `${resolve(request.dataDir)}\n${resolve(request.cwd)}`
    const current = this.current
    if (current?.key === key && current.connection.process.alive && current.connection.signature === signature) return current.connection
    this.current = undefined
    if (current) await current.connection.process.close()
    if (this.disposed) throw new Error('CLI 客户端已关闭')
    request.signal?.throwIfAborted()
    const connection = create()
    this.current = { key, connection }
    return connection
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const current = this.current
    this.current = undefined
    await current?.connection.process.close()
  }
}
