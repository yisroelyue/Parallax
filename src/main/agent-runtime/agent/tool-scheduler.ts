import { ToolRegistry, ToolContext, isImageToolOutput } from '../tools/types.js';

export interface ToolCall { id: string; name: string; arguments: Record<string, unknown>; }

/**
 * 并行执行一批工具调用（默认上限 4）。
 *
 * 声明了 `exclusiveGroup` 的工具（如桌面操作）不进并行 worker：同组调用按模型给出的顺序
 * 串行执行，且不与同组其他调用交错，避免截图序号、动作序号等会话状态互相踩踏。
 */
export async function executeToolCalls(registry: ToolRegistry, calls: ToolCall[], context: ToolContext, signal: AbortSignal, maxParallel = 4, onEvent?: (type:string, payload:Record<string,unknown>) => void) {
  context.signal = signal;
  const results: Array<{id:string; name:string; output:unknown; changes?:unknown[]; error?:{code:string;message:string}}> = [];
  const exclusiveTails = new Map<string, Promise<void>>();

  const run = async (index: number) => {
    const call = calls[index];
    if (signal.aborted) {
      results[index] = {id:call.id,name:call.name,output:'',error:{code:'ABORTED_BEFORE_DISPATCH',message:'Tool call aborted before dispatch'}};
      return;
    }
    onEvent?.('tool.start',{id:call.id,name:call.name,arguments:call.arguments});
    try {
      const result = await registry.execute(call.name, call.arguments, { ...context, toolCallId: call.id });
      const value = result && typeof result === 'object' && 'output' in result ? result as {output: unknown; changes?: unknown[]} : {output: result};
      results[index] = {id:call.id,name:call.name,output:value.output,changes:value.changes};
      // 事件流会进入渲染层并随消息落盘：截图只保留文字说明，base64 不进事件
      onEvent?.('tool.result',{id:call.id,name:call.name,output:isImageToolOutput(value.output) ? value.output.text : value.output,changes:value.changes ?? []});
    } catch (error) {
      const message = String(error);
      results[index] = {id:call.id,name:call.name,output:'',error:{code:'TOOL_ERROR',message}};
      onEvent?.('tool.error',{id:call.id,name:call.name,message});
    }
  };

  // 独占组的链必须在这里同步追加，才能与 cursor 分配顺序严格一致
  const dispatch = (index: number): Promise<void> => {
    const group = registry.get(calls[index].name)?.exclusiveGroup;
    if (!group) return run(index);
    const previous = exclusiveTails.get(group) ?? Promise.resolve();
    const current = previous.then(() => run(index), () => run(index));
    exclusiveTails.set(group, current);
    return current;
  };

  const pending: Promise<void>[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < calls.length) {
      const index = cursor++;
      if (registry.get(calls[index].name)?.exclusiveGroup) { pending.push(dispatch(index)); continue; }
      await run(index);
    }
  };
  await Promise.all(Array.from({length:Math.min(maxParallel, calls.length)}, () => worker()));
  await Promise.all(pending);
  return results;
}
