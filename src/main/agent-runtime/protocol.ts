/**
 * runtime 协议入口：类型的唯一来源是 src/shared/agent-protocol.ts。
 *
 * 这里只做转发与 runtime 内部命名别名，不再持有第二份字段定义——
 * 协议改动只改 shared（Flutter 仓库保留它自己的副本，两边语义对齐即可）。
 * reply() 是唯一留在本文件的运行时代码：构造一条服务端回包。
 */
import type {
  AgentAttachmentPayload,
  AgentClientMessage,
  AgentServerMessage,
} from '../../shared/agent-protocol.js';

export type { AgentQuestion, AgentPersonality } from '../../shared/agent-protocol.js';

export type ClientMessage = AgentClientMessage;
export type ServerMessage = AgentServerMessage;
export type WsAttachment = AgentAttachmentPayload;

export function reply(type: string, requestId: string, sessionId: string | undefined, payload: Record<string, unknown> = {}): ServerMessage {
  return { type, requestId, ...(sessionId ? {sessionId} : {}), payload };
}
