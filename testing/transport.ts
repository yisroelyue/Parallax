/**
 * 测试传输层：spawn Electron 子进程（--parallax-test-mode），双通道通信：
 * - 命令 + 应答：回环 TCP（127.0.0.1 随机端口；端口由桥经 stdout 前缀行
 *   广播后 harness 再连接）。Electron 主进程 Windows 下 stdin 不可用，
 *   故下行不能走 stdin；
 * - 事件：stdout 前缀行 `##PARALLAX-TEST##`。
 *
 * 职责：命令发送/应答关联、上行事件分发、ready 等待、退出与强杀清理。
 * 与业务用例逻辑解耦，runner 只面对 command()/onEvent()。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { connect, type Socket } from 'node:net'

import {
  TESTING_LINE_PREFIX,
  TESTING_PROTOCOL_VERSION,
  type TestCommand,
  type TestEvent,
  type TestHelloResult,
} from '../src/shared/testing-protocol'

export interface LaunchOptions {
  /** 应用主进程入口（out/main/index.js） */
  appEntry: string
  /** 隔离数据根（harness 已创建） */
  dataHome: string
  /** 隔离 Electron userData 目录（harness 已创建） */
  userDataDir: string
  /** 额外环境变量 */
  env?: Record<string, string>
  /** 等 ready 的超时（毫秒） */
  readyTimeoutMs?: number
}

interface PendingCommand {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** 分布式 Omit：TestCommand 是 discriminated union，直接 Omit 会把各分支的独有字段挤掉。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type CommandInput = DistributiveOmit<TestCommand, 'id'>

export class TransportError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class TestTransport {
  private proc: ChildProcess
  private socket: Socket | null = null
  private pending = new Map<number, PendingCommand>()
  private listeners = new Set<(event: TestEvent) => void>()
  private nextId = 1
  private stderrTail: string[] = []
  private exited = false
  private bridgePort: number | null = null

  private constructor(proc: ChildProcess) {
    this.proc = proc
  }

  /** spawn 并等 bridge.port + ready；失败（超时/进程退出）抛 TransportError。 */
  static launch(options: LaunchOptions): Promise<TestTransport> {
    const electronPath = createRequire(import.meta.url)('electron') as string
    return new Promise((resolve, reject) => {
      let settled = false
      const proc = spawn(electronPath, [options.appEntry, '--parallax-test-mode'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PARALLAX_TEST_MODE: '1',
          PARALLAX_TEST_HOME: options.dataHome,
          PARALLAX_TEST_USER_DATA: options.userDataDir,
          ...(options.env ?? {}),
        },
        // stdin 在 Electron 主进程不可用，但仍保留三管道便于万一排查
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      const transport = new TestTransport(proc)
      transport.wireStdout()

      let readySeen = false
      let portSeen = false
      const maybeConnect = () => {
        if (settled || !readySeen || !portSeen || transport.bridgePort === null) return
        transport.connectSocket(transport.bridgePort).then(
          () => {
            settled = true
            clearTimeout(timer)
            proc.removeAllListeners('exit')
            proc.on('exit', (code, signal) => transport.handleExit(code, signal))
            resolve(transport)
          },
          (error: Error) => {
            settled = true
            clearTimeout(timer)
            transport.kill()
            reject(new TransportError('CONNECT_ERROR', `连接命令通道失败: ${error.message}`))
          },
        )
      }

      proc.on('error', (error) => {
        if (settled) return
        settled = true
        reject(new TransportError('SPAWN_ERROR', `启动 Electron 失败: ${String(error)}`))
      })
      proc.on('exit', (code, signal) => {
        if (settled) return
        settled = true
        reject(
          new TransportError(
            'APP_EARLY_EXIT',
            `应用在 bridge 就绪前退出（code=${code} signal=${signal}）；stderr 尾部：\n${transport.stderrText()}`,
          ),
        )
      })

      const readyTimeoutMs = options.readyTimeoutMs ?? 60_000
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        transport.kill()
        reject(
          new TransportError(
            'READY_TIMEOUT',
            `等待应用桥就绪超时（${readyTimeoutMs}ms）；stderr 尾部：\n${transport.stderrText()}`,
          ),
        )
      }, readyTimeoutMs)

      transport.onEvent((event) => {
        if (event.kind === 'bridge.port') {
          transport.bridgePort = event.port
          portSeen = true
          maybeConnect()
        }
        if (event.kind === 'ready') {
          readySeen = true
          maybeConnect()
        }
        if (event.kind === 'app.fatal') {
          transport.stderrTail.push(`[app.fatal/${event.source}] ${event.message}`)
        }
      })
    })
  }

  /** 接管 stdout：前缀行 → 事件；stderr 入尾部缓冲供失败报告。 */
  private wireStdout(): void {
    const rl = createInterface({ input: this.proc.stdout! })
    rl.on('line', (line) => {
      if (!line.startsWith(TESTING_LINE_PREFIX)) return
      try {
        const event = JSON.parse(line.slice(TESTING_LINE_PREFIX.length)) as TestEvent
        if (event.kind === 'command.result') {
          // 命令应答应走 TCP；stdout 上出现视为桥的冗余输出，忽略
          return
        }
        for (const listener of this.listeners) listener(event)
      } catch {
        // 前缀行解析失败按噪音忽略
      }
    })
    const errRl = createInterface({ input: this.proc.stderr! })
    errRl.on('line', (line) => {
      this.stderrTail.push(line)
      if (this.stderrTail.length > 200) this.stderrTail.shift()
    })
  }

  private connectSocket(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = connect({ port, host: '127.0.0.1' })
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error(`连接 127.0.0.1:${port} 超时`))
      }, 10_000)
      socket.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.setEncoding('utf8')
        const rl = createInterface({ input: socket })
        rl.on('error', () => {
          // 子进程提前退出时 read ECONNRESET；由 socket close/进程退出统一归类。
        })
        rl.on('line', (line) => {
          const text = line.trim()
          if (!text) return
          try {
            const payload = JSON.parse(text) as {
              kind: 'command.result'
              id: number
              ok: boolean
              result?: unknown
              error?: { code: string; message: string }
            }
            if (payload.kind === 'command.result') this.dispatch(payload)
          } catch {
            // 无法解析的应答行忽略
          }
        })
        socket.on('close', () => {
          if (this.exited) return
          // 桥连接断开：唤醒悬挂命令，避免干等
          for (const [id, pending] of this.pending) {
            clearTimeout(pending.timer)
            pending.reject(new TransportError('BRIDGE_CLOSED', '命令通道连接已断开'))
            this.pending.delete(id)
          }
        })
        this.socket = socket
        resolve()
      })
    })
  }

  private dispatch(event: {
    kind: 'command.result'
    id: number
    ok: boolean
    result?: unknown
    error?: { code: string; message: string }
  }): void {
    const pending = this.pending.get(event.id)
    if (!pending) return
    this.pending.delete(event.id)
    clearTimeout(pending.timer)
    if (event.ok) pending.resolve(event.result)
    else
      pending.reject(
        new TransportError(event.error?.code ?? 'COMMAND_ERROR', event.error?.message ?? '命令失败'),
      )
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return
    this.exited = true
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(
        new TransportError('APP_EXITED', `应用进程退出（code=${code} signal=${signal}）`),
      )
      this.pending.delete(id)
    }
  }

  onEvent(listener: (event: TestEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  stderrText(): string {
    return this.stderrTail.join('\n')
  }

  isDead(): boolean {
    return this.exited
  }

  /** 发送命令并等应答；超时（缺省 15s）或应用退出时 reject。 */
  command<T = unknown>(cmd: CommandInput, timeoutMs = 15_000): Promise<T> {
    if (this.exited) {
      return Promise.reject(new TransportError('APP_EXITED', '应用进程已退出'))
    }
    if (!this.socket) {
      return Promise.reject(new TransportError('BRIDGE_CLOSED', '命令通道未连接'))
    }
    const id = this.nextId++
    const full = { ...cmd, id } as TestCommand
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new TransportError('COMMAND_TIMEOUT', `命令超时: ${full.cmd}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      this.socket!.write(`${JSON.stringify(full)}\n`)
    })
  }

  hello(): Promise<TestHelloResult> {
    return this.command<TestHelloResult>({
      cmd: 'hello',
      protocolVersion: TESTING_PROTOCOL_VERSION,
    })
  }

  /** 优雅退出：app.quit → 等进程退出，3s 未退强杀进程树。 */
  async quit(): Promise<void> {
    if (this.exited) return
    const exited = new Promise<void>((resolve) => {
      this.proc.once('exit', () => resolve())
    })
    try {
      await this.command({ cmd: 'app.quit' }, 5_000)
    } catch {
      // 应答失败也继续走强杀兜底
    }
    const killer = setTimeout(() => this.kill(), 3_000)
    await exited
    clearTimeout(killer)
    this.exited = true
  }

  /** 强杀进程树（Windows：taskkill /T /F）。 */
  kill(): void {
    if (this.exited || !this.proc.pid) return
    this.socket?.destroy()
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(this.proc.pid), '/T', '/F'], { windowsHide: true })
    } else {
      this.proc.kill('SIGKILL')
    }
  }
}
