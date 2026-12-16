/**
 * 测试桥：测试模式专属的控制通道（旁路，仅 main/index.ts 在
 * isTestMode() 时装配）。职责只有两件事：
 *
 * 1. 命令通道：监听 127.0.0.1 随机端口，把命令转发给既有 service
 *    （agent-host / settings / conversation / paths），自身不含业务逻辑，
 *    应答原路写回 socket。（不用 stdin：Electron 主进程在 Windows 下
 *    stdin 管道立即 EOF，实测不可用；端口经 stdout 广播给 harness。）
 *    photo.* 命令例外地穿透到渲染层：经 executeJavaScript 驱动 photo 页面
 *    暴露的测试钩子（页面侧有 ?parallax-test=1 标记才挂载，生产零暴露）。
 * 2. 事件通道：把 Agent 事件流、runtime 状态、进程异常以 `##PARALLAX-TEST##`
 *    前缀行镜像到 stdout，供外部 harness 消费（也便于人工直接观察）。
 *
 * 不注册 IPC；生产模式（无测试开关）本模块不会被加载。
 */

import { app, type BrowserWindow } from 'electron'
import { createServer, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import {
  TESTING_LINE_PREFIX,
  TESTING_PROTOCOL_VERSION,
  type TestCommand,
  type TestEvent,
  type TestHelloResult,
} from '../../shared/testing-protocol'
import { PARALLAX_HOME, PARALLAX_PATHS } from '../storage/paths'
import { clearAllSessionsForTest } from '../storage/session-store'
import { readSessionLogs } from '../agent-runtime/session-log'
import { APP_REGISTRY } from '../apps/registry'
import { saveSettings } from '../services/settings'
import { clearMemories } from '../agent-runtime/services/memory/memory-service'
import {
  clearEntitySession,
  getRuntimeStatus,
  getSessionSnapshot,
  onAgentEvent,
  onRuntimeStatus,
  restartRuntime,
  sendToAgent,
} from '../services/agent-host'

export interface TestingBridge {
  start(): void
}

function createTestingBridge(): TestingBridge {
  let seq = 0

  /** 上行事件：带前缀写 stdout；stdout 不可用（无管道）时静默，harness 会因等不到 ready 超时报环境错误。 */
  function emit(event: TestEvent): void {
    try {
      process.stdout?.write(`${TESTING_LINE_PREFIX}${JSON.stringify(event)}\n`)
    } catch {
      // 输出失败不反噬主流程
    }
  }

  /** 命令应答：写回命令来源的 socket 连接（与命令同通道）。 */
  function respond(socket: Socket, result: unknown): void {
    try {
      socket.write(`${JSON.stringify(result)}\n`)
    } catch {
      // 连接已断：应答丢失，harness 会按命令超时处理
    }
  }

  /** 日志行单行上限：轨迹/事件一行可能很大，切片只取可读的开头。 */
  const MAX_LOG_LINE_CHARS = 2000

  /** photo 测试窗口引用（photo.open 创建、photo.call 驱动；跨用例不复用）。 */
  let photoTestWindow: BrowserWindow | null = null

  /**
   * 驱动 photo 渲染层测试钩子：页面在测试模式（URL ?parallax-test=1）把钩子
   * 挂到 window.__parallaxPhotoTest（见 renderer apps/photo/testing.ts），
   * 这里经 executeJavaScript 调用，返回值须为可结构化克隆的普通值。
   */
  async function photoInvoke(
    window: BrowserWindow,
    action: string,
    args: unknown[],
  ): Promise<unknown> {
    const script =
      `window.__parallaxPhotoTest ? window.__parallaxPhotoTest.invoke(${JSON.stringify(action)}, ` +
      `${JSON.stringify(args)}) : Promise.reject(new Error('photo 测试钩子未就绪'))`
    return window.webContents.executeJavaScript(script, true)
  }

  /** 读文本文件尾部 N 行（文件不存在返回 exists:false，不视为错误） */
  async function tailFile(path: string, tailLines: number): Promise<{ exists: boolean; lines: string[] }> {
    if (!existsSync(path)) return { exists: false, lines: [] }
    try {
      const raw = await readFile(path, 'utf8')
      const lines = raw.split(/\r?\n/).filter((line) => line !== '')
      return {
        exists: true,
        lines: lines.slice(-Math.max(1, tailLines)).map((line) =>
          line.length > MAX_LOG_LINE_CHARS
            ? `${line.slice(0, MAX_LOG_LINE_CHARS)}…（已截断，原 ${line.length} 字符）`
            : line,
        ),
      }
    } catch (error) {
      throw new Error(`读取日志失败 ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function handle(command: TestCommand): Promise<unknown> {
    switch (command.cmd) {
      case 'hello': {
        if (command.protocolVersion !== TESTING_PROTOCOL_VERSION) {
          throw Object.assign(
            new Error(
              `协议版本不匹配: harness=${command.protocolVersion} app=${TESTING_PROTOCOL_VERSION}`,
            ),
            { code: 'PROTOCOL_MISMATCH' },
          )
        }
        const result: TestHelloResult = {
          protocolVersion: TESTING_PROTOCOL_VERSION,
          appVersion: app.getVersion(),
          pid: process.pid,
          dataHome: PARALLAX_HOME,
          commands: [
            'hello',
            'ping',
            'settings.provision',
            'agent.send',
            'session.get',
            'session.clear',
            'conversation.reset',
            'photo.open',
            'photo.call',
            'logs.read',
            'app.restart',
            'app.quit',
          ],
        }
        return result
      }

      case 'ping':
        return { pong: true, pid: process.pid }

      case 'settings.provision': {
        const llm = command.llm
        if (!llm?.url || !llm?.apiKey || !llm?.model) {
          throw Object.assign(new Error('LLM 配置不完整（url/apiKey/model 必填）'), {
            code: 'BAD_PROVISION',
          })
        }
        await saveSettings({
          profiles: [
            {
              id: 'test-profile',
              name: 'Test Profile',
              protocol: llm.platform === 'anthropic' ? 'anthropic' : 'openai',
              baseUrl: llm.url,
              apiKey: llm.apiKey,
              model: llm.model,
            },
          ],
          activeProfileId: 'test-profile',
          webSearchApiKey: '',
          agentSystemPrompt: '',
          agentUsageRules: '',
          panelAppIds: [],
          logCategories: {
            system: { console: false, file: true },
            llm: { console: false, file: true },
          },
          userName: '',
          userAvatar: '',
          sidePanelSide: 'left',
        })
        // 应答脱敏：不回传 apiKey
        return { profileId: 'test-profile', baseUrl: llm.url, model: llm.model }
      }

      case 'agent.send': {
        if (!command.message) {
          throw Object.assign(new Error('缺少 message'), { code: 'BAD_COMMAND' })
        }
        // sendToAgent 内部异步处理：错误经 agent.error 事件流出（channel 层 catch），
        // 这里只确认已接收。
        await sendToAgent(command.message)
        return { accepted: true }
      }

      case 'session.get': {
        return getSessionSnapshot(command.entity ?? 'agent')
      }

      case 'session.clear': {
        return { sessionId: await clearEntitySession(command.entity ?? 'agent') }
      }

      case 'conversation.reset': {
        // 用例隔离：删除整个 sessions 根、清空记忆库，并重置 runtime 上下文。
        // 记忆会注入 system 前缀，跨 case 残留会让后一个用例的回答带上前一个用例的内容。
        await clearAllSessionsForTest()
        await clearMemories()
        await sendToAgent({
          type: 'session.reset',
          requestId: `test-reset-${Date.now()}`,
          sessionId: 'agent',
        })
        return { reset: true }
      }

      case 'photo.open': {
        const file = command.file
        if (typeof file !== 'string' || !file) {
          throw Object.assign(new Error('缺少 file（图片绝对路径）'), { code: 'BAD_COMMAND' })
        }
        if (!isAbsolute(file)) {
          throw Object.assign(new Error('file 必须是绝对路径'), { code: 'BAD_COMMAND' })
        }
        if (!existsSync(file) || !statSync(file).isFile()) {
          throw Object.assign(new Error(`图片文件不存在: ${file}`), { code: 'BAD_COMMAND' })
        }
        const module = APP_REGISTRY.find((app) => app.id === 'photo')
        if (!module) {
          throw Object.assign(new Error('photo 应用未注册'), { code: 'APP_NOT_FOUND' })
        }
        // 用例隔离：先关上一个 photo 测试窗口（一文件一窗口，跨用例不复用）
        if (photoTestWindow && !photoTestWindow.isDestroyed()) photoTestWindow.close()
        photoTestWindow = module.createWindow({ filePath: file })
        // 轮询等渲染层测试钩子挂载 + 图片解码完成（loadError 立即返回）
        const deadline = Date.now() + 20_000
        let lastError = ''
        for (;;) {
          if (photoTestWindow.isDestroyed()) {
            throw Object.assign(new Error('photo 窗口提前关闭'), { code: 'PHOTO_WINDOW_LOST' })
          }
          try {
            const snap = (await photoInvoke(photoTestWindow, 'snapshot', [])) as {
              ready?: boolean
              loadError?: string
            }
            if (snap?.loadError) {
              lastError = `图片加载失败: ${snap.loadError}`
              break
            }
            if (snap?.ready) return { ok: true, file }
          } catch {
            // 页面尚未加载完（钩子未挂载）：继续轮询到超时
          }
          if (Date.now() > deadline) break
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        throw Object.assign(
          new Error(lastError || '等待 photo 页面/图片就绪超时'),
          { code: lastError ? 'PHOTO_LOAD_ERROR' : 'PHOTO_READY_TIMEOUT' },
        )
      }

      case 'photo.call': {
        const window = photoTestWindow
        if (!window || window.isDestroyed()) {
          throw Object.assign(new Error('photo 窗口未打开（先执行 photo.open）'), {
            code: 'PHOTO_NO_WINDOW',
          })
        }
        const { action, args } = command
        if (typeof action !== 'string' || !action) {
          throw Object.assign(new Error('缺少 action'), { code: 'BAD_COMMAND' })
        }
        return photoInvoke(window, action, Array.isArray(args) ? args : [])
      }

      case 'logs.read': {
        const tailLines = command.tailLines ?? 200
        if (command.target === 'conversation') {
          // 对话级切片读当前 Agent 会话的 logs.jsonl：请求报文另在 requests.jsonl
          const logs = await readSessionLogs({ kind: 'agent' }, tailLines)
          return {
            exists: logs.length > 0,
            lines: logs.map((entry) => JSON.stringify(entry)),
          }
        }
        return tailFile(
          command.target === 'renderer' ? PARALLAX_PATHS.rendererLogFile : PARALLAX_PATHS.logFile,
          tailLines,
        )
      }

      case 'app.restart':
        await restartRuntime()
        return { state: 'running' }

      case 'app.quit':
        return { quitting: true }
    }
  }

  return {
    start(): void {
      // —— 命令通道：回环 TCP，端口随机分配后经 stdout 广播 ——
      const server = createServer((socket) => {
        socket.setEncoding('utf8')
        socket.on('error', () => {
          // harness 断开等连接异常不反噬主进程
        })
        const rl = createInterface({ input: socket })
        rl.on('line', (line) => {
          const text = line.trim()
          if (!text) return
          let command: TestCommand
          try {
            command = JSON.parse(text) as TestCommand
          } catch {
            emit({ kind: 'bridge.log', level: 'warn', message: '忽略无法解析的命令行' })
            return
          }
          if (typeof command?.id !== 'number' || typeof command?.cmd !== 'string') {
            emit({ kind: 'bridge.log', level: 'warn', message: '忽略缺少 id/cmd 的命令' })
            return
          }
          void handle(command)
            .then((result) => {
              respond(socket, { kind: 'command.result', id: command.id, ok: true, result })
              if (command.cmd === 'app.quit') app.quit()
            })
            .catch((error: unknown) => {
              const code =
                typeof error === 'object' && error !== null && 'code' in error
                  ? String((error as { code?: unknown }).code)
                  : 'INTERNAL_ERROR'
              respond(socket, {
                kind: 'command.result',
                id: command.id,
                ok: false,
                error: { code, message: error instanceof Error ? error.message : String(error) },
              })
            })
        })
      })
      server.on('error', (error) => {
        emit({ kind: 'bridge.log', level: 'error', message: `命令通道异常: ${String(error)}` })
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address === 'object') {
          emit({ kind: 'bridge.port', port: address.port })
        }
      })

      // —— 事件通道：Agent 事件全量镜像到 stdout ——
      onAgentEvent((message) => {
        emit({ kind: 'agent.event', seq: seq++, message })
      })

      let readySent = false
      const notifyReady = (state: string, message?: string) => {
        if (readySent) return
        readySent = true
        emit({
          kind: 'ready',
          appVersion: app.getVersion(),
          pid: process.pid,
          dataHome: PARALLAX_HOME,
          runtime: { state, message },
        })
      }
      onRuntimeStatus((status) => {
        if (status.state === 'running') notifyReady(status.state, status.message)
      })
      // 装配可能晚于 ensureAgentStarted 完成：runtime 已 running 时立即补发
      if (getRuntimeStatus().state === 'running') notifyReady('running')

      // —— 进程级异常归档（仅测试模式接管，生产行为不变）——
      process.on('uncaughtException', (error) => {
        emit({
          kind: 'app.fatal',
          source: 'uncaughtException',
          message: `${String(error)}`,
        })
      })
      process.on('unhandledRejection', (reason) => {
        emit({
          kind: 'app.fatal',
          source: 'unhandledRejection',
          message: String(reason),
        })
      })
    },
  }
}

export { createTestingBridge }
