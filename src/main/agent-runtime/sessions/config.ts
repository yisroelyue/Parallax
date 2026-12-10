/** 会话参数集中定义。 */
export const SESSION_CONFIG = {
  /** 上下文窗口（token），/status 与展示共用 */
  contextWindow: 256_000,
  /** 空闲清空：最后一条用户消息满 1 小时 */
  idleMs: 60 * 60 * 1000,
  /** 忙碌/等待回答时的复查间隔 */
  idleRecheckMs: 5 * 60 * 1000,
  /** 单条请求报文安全阀 */
  requestRecordMaxBytes: 4 * 1024 * 1024,
} as const

/** 测试/开发可经环境变量缩短空闲时间，避免真等 1 小时。 */
export function sessionIdleMs(): number {
  const raw = Number(process.env.PARALLAX_SESSION_IDLE_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : SESSION_CONFIG.idleMs
}

/** 字符数 / 4 的粗略 token 估算。 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}
