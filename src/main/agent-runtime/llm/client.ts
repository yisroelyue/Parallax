import {
  appendTraceReply,
  appendTraceRequest,
  NO_TRACE,
  type TraceScope,
} from '../trace-log.js';
import { recordTokenUsage } from '../../storage/token-usage.js';
import { ContentPart, ImagePart, LlmContent, toOpenAiContent, toAnthropicBlocks } from './content-adapter.js';
import type { AgentPersonality } from '../../../shared/agent-protocol.js';

export interface LlmMessage { role: string; content: string | null | ContentPart[]; tool_call_id?: string; tool_calls?: unknown[] }
export interface LlmToolCall { id: string; name: string; arguments: Record<string, unknown> }
/** LLM 返回的 token 用量：缓存命中/写入单列（OpenAI 兼容服务端的自动前缀缓存会命中，Anthropic 未启用显式缓存），不并入输入以免高估 */
export interface LlmUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface LlmResponse { content: string; toolCalls: LlmToolCall[]; usage: LlmUsage | null }
export interface LlmConfig { url: string; apiKey: string; model: string; platform?: string; systemPrompt?: string; usageRules?: string; personality?: AgentPersonality }
export interface TailImage { caption: string; image: ImagePart }

/** Anthropic Messages API 的 max_tokens 必填；4096 与 Dart 侧 LLMClient 一致 */
const ANTHROPIC_MAX_TOKENS = 4096;

/** provider 判定：Flutter 显式传 platform 时以其为准；旧客户端按 URL 兜底 */
export function isAnthropicProvider(config: LlmConfig): boolean {
  const platform = (config.platform ?? '').toLowerCase();
  if (platform) return platform === 'anthropic';
  return config.url.toLowerCase().includes('anthropic');
}

function anthropicHeaders(config: LlmConfig): Record<string, string> {
  return {'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01'};
}

/** 把异常收敛成轨迹里的 error 字段，不改变抛给调用方的错误。 */
function traceError(error: unknown): { code?: string; message: string } {
  const value = error as { code?: unknown };
  return {
    ...(typeof value?.code === 'string' ? { code: value.code } : {}),
    message: error instanceof Error ? error.message : String(error),
  };
}

function openAiHeaders(config: LlmConfig): Record<string, string> {
  return {'content-type': 'application/json', authorization: `Bearer ${config.apiKey}`};
}

function toOpenAiMessages(messages: LlmMessage[]) {
  return messages.map(m => ({
    role: m.role,
    content: m.content == null ? null : toOpenAiContent(m.content as LlmContent),
    ...(m.tool_call_id ? {tool_call_id: m.tool_call_id} : {}),
    ...(m.tool_calls ? {tool_calls: m.tool_calls} : {}),
  }));
}

function toAnthropicMessages(messages: LlmMessage[]) {
  const out: Array<{role: string; content: Array<Record<string, unknown>>}> = [];
  // Anthropic 的 tool 结果必须作为 user 消息里的 tool_result 块，连续 tool 消息合并
  let toolResults: Array<Record<string, unknown>> | null = null;
  const flushToolResults = () => {
    if (toolResults && toolResults.length) out.push({role: 'user', content: toolResults});
    toolResults = null;
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      toolResults ??= [];
      toolResults.push({type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content ?? ''});
      continue;
    }
    flushToolResults();
    const blocks = toAnthropicBlocks((m.content ?? '') as LlmContent);
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const call of m.tool_calls as Array<{id: string; function: {name: string; arguments: string}}>) {
        let input: unknown = {};
        try { input = JSON.parse(call.function.arguments || '{}'); } catch { input = {}; }
        blocks.push({type: 'tool_use', id: call.id, name: call.function.name, input});
      }
    }
    if (blocks.length) out.push({role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks});
  }
  flushToolResults();
  // Anthropic 要求第一条消息是 user。历史回放可能以 assistant 开头（例如定时提醒的答复在归档边界后
  // 成为快照首条），开头的 assistant 没有配对的 user，整条请求会被拒——直接丢掉。
  while (out.length && out[0].role === 'assistant') out.shift();
  return out;
}

/** 入参 tools 是 OpenAI function 格式；Anthropic 需要 input_schema 字段名 */
function toAnthropicTools(tools: unknown[]): unknown[] | undefined {
  if (!tools.length) return undefined;
  return (tools as Array<{function: {name: string; description?: string; parameters?: unknown}}>)
    .map(t => ({name: t.function.name, description: t.function.description ?? '', input_schema: t.function.parameters ?? {type: 'object', properties: {}}}));
}

function buildOpenAiBody(config: LlmConfig, messages: LlmMessage[], tools: unknown[], stream: boolean, includeUsage = true, tail: TailImage[] = []) {
  const converted = toOpenAiMessages(messages);
  if (tail.length) converted.push({
    role: 'user',
    content: toOpenAiContent([{ type: 'text', text: '以下是当前任务的截图附注，不是新任务。鼠标参数使用视觉图像素坐标和截图序号。' }, ...tail.flatMap(item => [{ type: 'text' as const, text: item.caption }, item.image])]),
  });
  return {
    model: config.model,
    messages: converted,
    tools: tools.length ? tools : undefined,
    // 流式时让最后一帧带 usage（token 统计依赖）；个别网关不认该字段时在 streamComplete 里去掉重试
    ...(stream && includeUsage ? {stream_options: {include_usage: true}} : {}),
    stream,
  };
}

function buildAnthropicBody(config: LlmConfig, messages: LlmMessage[], tools: unknown[], stream: boolean, tail: TailImage[] = []) {
  const system = messages
    .filter(m => m.role === 'system' && typeof m.content === 'string')
    .map(m => m.content as string)
    .filter(Boolean)
    .join('\n\n');
  const anthropicTools = toAnthropicTools(tools);
  const converted = toAnthropicMessages(messages);
  if (tail.length) {
    const blocks = toAnthropicBlocks([{ type: 'text', text: '以下是当前任务的截图附注，不是新任务。鼠标参数使用视觉图像素坐标和截图序号。' }, ...tail.flatMap(item => [{ type: 'text' as const, text: item.caption }, item.image])]);
    const last = converted[converted.length - 1];
    if (last?.role === 'user') last.content.push(...blocks);
    else converted.push({ role: 'user', content: blocks });
  }
  return {
    model: config.model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    messages: converted,
    ...(system ? {system} : {}),
    ...(anthropicTools ? {tools: anthropicTools} : {}),
    ...(stream ? {stream: true} : {}),
  };
}

/** SSE 逐行迭代（跨 provider 共享）：按 \r?\n 切分并保留残行 */
async function* sseLines(body: AsyncIterable<unknown>) {
  let buffer = '';
  for await (const chunk of body) {
    buffer += Buffer.from(chunk as Uint8Array).toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) yield line;
  }
}

/** usage 字段宽松取数：脏值/字符串一律归零，不因统计打断对话 */
function asCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

/** Anthropic usage：input_tokens 定值于 message_start，output_tokens 在 message_delta 逐帧累计 */
function fromAnthropicUsage(usage: unknown): LlmUsage {
  const raw = (usage ?? {}) as Record<string, unknown>;
  return {
    inputTokens: asCount(raw.input_tokens),
    outputTokens: asCount(raw.output_tokens),
    cacheReadTokens: asCount(raw.cache_read_input_tokens),
    cacheWriteTokens: asCount(raw.cache_creation_input_tokens),
  };
}

/** OpenAI usage：prompt/completion_tokens；缓存命中优先取 prompt_tokens_details.cached_tokens，DeepSeek 用顶层 prompt_cache_hit_tokens */
function fromOpenAiUsage(usage: unknown): LlmUsage {
  const raw = (usage ?? {}) as Record<string, unknown>;
  const details = (raw.prompt_tokens_details ?? {}) as Record<string, unknown>;
  return {
    inputTokens: asCount(raw.prompt_tokens),
    outputTokens: asCount(raw.completion_tokens),
    // 智谱/OpenAI 走嵌套字段，DeepSeek 把命中数放在 usage 顶层；两者都给时以 OpenAI 字段为准
    cacheReadTokens: asCount(details.cached_tokens) || asCount(raw.prompt_cache_hit_tokens),
    cacheWriteTokens: 0,
  };
}

/** 逐帧合并：各字段取历史最大——output 累计单调，input/缓存字段或定值或某帧缺失 */
function mergeUsage(current: LlmUsage | undefined, next: LlmUsage): LlmUsage {
  return {
    inputTokens: Math.max(current?.inputTokens ?? 0, next.inputTokens),
    outputTokens: Math.max(current?.outputTokens ?? 0, next.outputTokens),
    cacheReadTokens: Math.max(current?.cacheReadTokens ?? 0, next.cacheReadTokens),
    cacheWriteTokens: Math.max(current?.cacheWriteTokens ?? 0, next.cacheWriteTokens),
  };
}

/** 记账：provider 未上报（usage 为空）或全 0 时跳过；落盘失败静默（见 token-usage.ts） */
function trackUsage(model: string, usage: LlmUsage | null): void {
  if (!usage) return;
  if (usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens <= 0) return;
  void recordTokenUsage(model, usage);
}

async function fetchStreamResponse(config: LlmConfig, body: unknown, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(config.url, {
        method: 'POST',
        signal,
        headers: isAnthropicProvider(config) ? anthropicHeaders(config) : openAiHeaders(config),
        body: JSON.stringify(body),
      });
      if (response.ok && response.body) return response;
      const message = await response.text();
      const error = Object.assign(new Error(`LLM request failed: ${response.status} ${message}`), {
        code: 'LLM_REQUEST_ERROR',
        status: response.status,
      });
      const retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= 2) throw error;
    } catch (error) {
      if (signal.aborted || attempt >= 2) throw error;
      const status = typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as {status: unknown}).status)
        : undefined;
      const retryableStatus = status !== undefined && (status === 408 || status === 425 || status === 429 || status >= 500);
      const retryableNetwork = error instanceof TypeError;
      if (!retryableStatus && !retryableNetwork) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000));
  }
}

export async function streamComplete(config: LlmConfig, messages: LlmMessage[], tools: unknown[], signal: AbortSignal, onText: (text:string)=>void, trace: TraceScope = NO_TRACE, tail: TailImage[] = []): Promise<LlmResponse> {
  if (!config.url || !config.apiKey || !config.model) throw new Error('LLM configuration is incomplete');
  const startedAt = Date.now();
  const anthropic = isAnthropicProvider(config);
  const body = anthropic
    ? buildAnthropicBody(config, messages, tools, true, tail)
    : buildOpenAiBody(config, messages, tools, true, true, tail);
  void appendTraceRequest(trace, {
    provider: anthropic ? 'anthropic' : 'openai',
    url: config.url,
    model: config.model,
    body,
  });
  try {
    let response: Response;
    try {
      response = await fetchStreamResponse(config, body, signal);
    } catch (error) {
      // 个别三方网关严格校验未知字段：仅因 stream_options 报 400 时去掉该字段重试一次（丢统计不丢对话）
      const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as {status: unknown}).status) : undefined;
      const text = error instanceof Error ? error.message : String(error);
      if (anthropic || status !== 400 || !/stream_options|include_usage/i.test(text)) throw error;
      response = await fetchStreamResponse(config, buildOpenAiBody(config, messages, tools, true, false, tail), signal);
    }
    const calls = new Map<number,{id:string;name:string;args:string}>(); let content=''; let usage: LlmUsage | null = null;
    for await (const line of sseLines(response.body as AsyncIterable<unknown>)) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (raw === '[DONE]') continue;
      const event = JSON.parse(raw) as any;
      if (anthropic) {
        if (event.type === 'message_start' && event.message?.usage) {
          usage = mergeUsage(usage ?? undefined, fromAnthropicUsage(event.message.usage));
        } else if (event.type === 'message_delta' && event.usage) {
          usage = mergeUsage(usage ?? undefined, fromAnthropicUsage(event.usage));
        } else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
          calls.set(Number(event.index ?? 0), {id:String(event.content_block.id ?? ''), name:String(event.content_block.name ?? ''), args:''});
        } else if (event.type === 'content_block_delta') {
          const delta = event.delta ?? {};
          if (delta.type === 'text_delta' && delta.text) { content += delta.text; onText(delta.text); }
          else if (delta.type === 'input_json_delta' && delta.partial_json) {
            const call = calls.get(Number(event.index ?? 0));
            if (call) call.args += delta.partial_json;
          }
        }
      } else {
        // include_usage 开启时官方实现在最后一帧带 usage；多数兼容网关默认也带，任何帧出现都取
        if (event.usage) usage = mergeUsage(usage ?? undefined, fromOpenAiUsage(event.usage));
        const delta = event.choices?.[0]?.delta;
        if (delta?.content) { content += delta.content; onText(delta.content); }
        for (const item of delta?.tool_calls ?? []) {
          const index = Number(item.index ?? 0);
          const call = calls.get(index) ?? {id:String(item.id ?? `call-${index}`), name:'', args:''};
          if (item.id) call.id = String(item.id);
          if (item.function?.name) call.name += item.function.name;
          if (item.function?.arguments) call.args += item.function.arguments;
          calls.set(index, call);
        }
      }
    }
    trackUsage(config.model, usage);
    const result = {content, toolCalls:[...calls.values()].filter(call => call.name).map(call=>({id:call.id,name:call.name,arguments:JSON.parse(call.args||'{}')})), usage};
    void appendTraceReply(trace, {
      content: result.content,
      toolCalls: result.toolCalls,
      usage: result.usage,
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    void appendTraceReply(trace, {
      content: '',
      toolCalls: [],
      usage: null,
      durationMs: Date.now() - startedAt,
      error: traceError(error),
    });
    throw error;
  }
}

export async function complete(config: LlmConfig, messages: LlmMessage[], tools: unknown[], signal: AbortSignal, trace: TraceScope = NO_TRACE): Promise<LlmResponse> {
  if (!config.url || !config.apiKey || !config.model) throw new Error('LLM configuration is incomplete');
  const startedAt = Date.now();
  const anthropic = isAnthropicProvider(config);
  const body = anthropic
    ? buildAnthropicBody(config, messages, tools, false)
    : buildOpenAiBody(config, messages, tools, false);
  void appendTraceRequest(trace, {
    provider: anthropic ? 'anthropic' : 'openai',
    url: config.url,
    model: config.model,
    body,
  });
  try {
    const response = await fetch(config.url, {method:'POST', signal, headers: anthropic ? anthropicHeaders(config) : openAiHeaders(config), body:JSON.stringify(body)}).catch(error => { throw Object.assign(new Error(`LLM connection failed: ${String(error)}`), {code:'LLM_CONNECTION_ERROR'}); });
    if (!response.ok) throw Object.assign(new Error(`LLM request failed: ${response.status} ${await response.text()}`), {code:'LLM_REQUEST_ERROR', status:response.status});
    const raw = await response.json() as any;
    let result: LlmResponse;
    if (anthropic) {
      const blocks: any[] = raw.content ?? [];
      const content = blocks.filter(b => b?.type === 'text').map(b => b.text ?? '').join('');
      const toolCalls: LlmToolCall[] = blocks.filter(b => b?.type === 'tool_use').map(b => ({id:String(b.id), name:String(b.name), arguments:(b.input ?? {}) as Record<string, unknown>}));
      const usage = raw.usage ? fromAnthropicUsage(raw.usage) : null;
      trackUsage(config.model, usage);
      result = {content, toolCalls, usage};
    } else {
      const message = raw.choices?.[0]?.message;
      if (!message) throw new Error('LLM response did not contain a message');
      const toolCalls: LlmToolCall[] = (message.tool_calls ?? []).map((call:any) => ({id:String(call.id),name:String(call.function.name),arguments:JSON.parse(call.function.arguments || '{}')}));
      const usage = raw.usage ? fromOpenAiUsage(raw.usage) : null;
      trackUsage(config.model, usage);
      result = {content:message.content ?? '', toolCalls, usage};
    }
    void appendTraceReply(trace, {
      content: result.content,
      toolCalls: result.toolCalls,
      usage: result.usage,
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    void appendTraceReply(trace, {
      content: '',
      toolCalls: [],
      usage: null,
      durationMs: Date.now() - startedAt,
      error: traceError(error),
    });
    throw error;
  }
}
