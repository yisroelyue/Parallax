/**
 * 测试控制协议：外部测试驱动方（testing/ harness）与主进程测试桥
 * （main/testing/bridge.ts）之间的消息类型，唯一来源。
 *
 * 传输形态（Electron 主进程 stdin 在 Windows 下不可用，故双通道）：
 * - 命令下行 + 应答上行：回环 TCP（127.0.0.1 随机端口，端口经 stdout 广播），
 *   每行一个 JSON；
 * - 事件上行：stdout 每行 `##PARALLAX-TEST##` 前缀 + 事件对象（前缀免疫
 *   Chromium 等库的 stdout 噪音，也便于人工直接观察）。
 *
 * 业务命令不在此枚举：`agent.send` 透传 AgentClientMessage（复用
 * agent-protocol.ts），协议扩展优先走透传而不是加命令。
 */

import type { AgentClientMessage, AgentServerMessage } from './agent-protocol'

/** 协议版本：不兼容变更时 +1，握手时不匹配立即报错，不静默降级 */
export const TESTING_PROTOCOL_VERSION = 1

/** stdout 上行行的前缀，harness 只认带前缀的行 */
export const TESTING_LINE_PREFIX = '##PARALLAX-TEST##'

/** settings.provision 注入的 LLM 凭据（harness 从环境变量取得，不进用例文件） */
export interface TestLlmProvision {
  url: string
  apiKey: string
  model: string
  /** 'openai' | 'anthropic'，缺省按 URL 兜底（与生产一致） */
  platform?: string
}

export type TestCommand =
  | { id: number; cmd: 'hello'; protocolVersion: number }
  | { id: number; cmd: 'ping' }
  | { id: number; cmd: 'settings.provision'; llm: TestLlmProvision }
  | {
      id: number
      cmd: 'agent.send'
      /** 透传给 agent-host.sendToAgent 的协议消息（chat.start / session.reset / user.answer …） */
      message: AgentClientMessage
    }
  | { id: number; cmd: 'conversation.reset' }
  | {
      id: number
      cmd: 'photo.open'
      /** 要打开的图片绝对路径（用例目录内） */
      file: string
    }
  | {
      id: number
      cmd: 'photo.call'
      /** 渲染层测试钩子动作名（snapshot / selectRatio / applyCrop / dragDraft …） */
      action: string
      /** 动作参数（透传，钩子自行校验） */
      args?: unknown[]
    }
  | {
      id: number
      cmd: 'logs.read'
      /** main：主运行日志；renderer：渲染进程日志；conversation：当前 Agent 会话 logs.jsonl */
      target: 'main' | 'renderer' | 'conversation'
      /** 只取尾部 N 行（缺省 200） */
      tailLines?: number
    }
  | {
      id: number
      cmd: 'session.get'
      /** 实体 key：agent / bot:<id>；缺省 agent */
      entity?: string
    }
  | {
      id: number
      cmd: 'session.clear'
      /** 实体 key：agent / bot:<id>；缺省 agent */
      entity?: string
    }
  | { id: number; cmd: 'app.restart' }
  | { id: number; cmd: 'app.quit' }

/** hello 的应答载荷（command.result.result） */
export interface TestHelloResult {
  protocolVersion: number
  appVersion: string
  pid: number
  /** 实际生效的数据根目录（隔离目录绝对路径，供报告核对） */
  dataHome: string
  /** 本桥支持的命令清单（能力协商：harness 据此判断可用性） */
  commands: string[]
}

export type TestEvent =
  | {
      kind: 'ready'
      appVersion: string
      pid: number
      dataHome: string
      /** runtime 状态快照 */
      runtime: { state: string; message?: string }
    }
  | {
      /** 命令通道端口广播：Electron 主进程 stdin 在 Windows 下不可用，命令走回环 TCP。
       *  端口随启动随机分配，经 stdout 前缀行告诉 harness 再连接。 */
      kind: 'bridge.port'
      port: number
    }
  | {
      kind: 'command.result'
      id: number
      ok: boolean
      result?: unknown
      error?: { code: string; message: string }
    }
  | {
      /** agent:event 广播的全量镜像（含 llm.token），harness 自行按 sessionId/requestId 过滤 */
      kind: 'agent.event'
      seq: number
      message: AgentServerMessage
    }
  | {
      kind: 'app.fatal'
      source: 'uncaughtException' | 'unhandledRejection'
      message: string
    }
  | {
      /** 桥自身的诊断信息（非致命），用于报告排障 */
      kind: 'bridge.log'
      level: 'info' | 'warn' | 'error'
      message: string
    }
