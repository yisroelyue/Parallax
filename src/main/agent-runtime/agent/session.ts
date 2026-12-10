import { randomUUID } from 'node:crypto';
import { ContentPart } from '../llm/content-adapter.js';

export type SessionEvent = { type: string; turn: number; step?: number; at: number; payload?: Record<string, unknown> };

/** runtime 上下文消息。turn/at 供归档按完整回合切分与生成时间段。 */
export interface SessionMessage {
  role: string;
  content: string | null | ContentPart[];
  tool_call_id?: string;
  tool_calls?: unknown[];
  turn?: number;
  at?: number;
  /** 应用内部事件：以 user 角色按时间顺序留在对话里，归档与视图按此标记区分。 */
  internalEvent?: boolean;
}

export class AgentSession {
  readonly id: string;
  readonly events: SessionEvent[] = [];
  turn = 0;
  step = 0;
  readonly messages: SessionMessage[] = [];
  /** system 前缀需要重建（归档裁剪/配置变化） */
  prefixDirty = true;
  /** 上一次构建的 system 前缀签名；相同则复用，保持缓存前缀稳定 */
  prefixSignature?: string;
  /** 手动 /compact 生成的摘要；随 system 前缀一起重建 */
  compactSummary?: string;
  /** 本会话经 load_tools 激活的懒加载工具；随会话销毁，不落盘。 */
  readonly activatedTools = new Set<string>();
  private active: Promise<unknown> | undefined;
  constructor(id = `session-${randomUUID()}`) { this.id = id; }
  append(type: string, payload?: Record<string, unknown>) { this.events.push({type, turn:this.turn, ...(this.step ? {step:this.step} : {}), at:Date.now(), ...(payload ? {payload} : {})}); }
  async runExclusive<T>(job: () => Promise<T>): Promise<T> {
    while (this.active) await this.active.catch(() => undefined);
    let resolve!: () => void; const done = new Promise<void>(r => { resolve = r }); this.active = done;
    try { return await job(); } finally { this.active = undefined; resolve(); }
  }
}
