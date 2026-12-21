import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { type ToolContext, ToolRegistry, ToolResult } from './types.js';
import { replaceEditTarget } from './edit-match.js';
import { maxBytesForMime, mimeFromPath } from '../../../shared/attachments.js';
import { SUPPORTED_IMAGE_MIME } from '../llm/content-adapter.js';

function absolutePath(input: string) {
  if (!isAbsolute(input)) throw new Error(`需要绝对路径：${input}`);
  return resolve(input);
}
function params(properties: Record<string, unknown>, required: string[] = []) { return {type:'object', properties, required}; }
function diff(path: string, before: string | null, after: string | null, operation: 'create'|'edit'|'delete'): ToolResult {
  const oldLines = (before ?? '').split(/\r?\n/); const newLines = (after ?? '').split(/\r?\n/);
  let start = 0; while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let endOld = oldLines.length - 1, endNew = newLines.length - 1; while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) { endOld--; endNew--; }
  const removed = oldLines.slice(start, endOld + 1), added = newLines.slice(start, endNew + 1);
  const lines = [`--- a/${path}`, `+++ b/${path}`, `@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`, ...removed.map(x => `-${x}`), ...added.map(x => `+${x}`)];
  return {output: `${operation}d ${path}`, changes: [{path, operation, diff: lines.join('\n'), additions: added.length, deletions: removed.length}]};
}
/** edit 匹配失败时的纠偏提示：按首行去空白比较找到文件中的实际行，暴露真实缩进，避免模型盲猜缩进反复重试 */
function editHint(before: string, old: string) {
  const first = old.split('\n').map(line => line.trim()).find(Boolean);
  if (!first) return '';
  const hits: string[] = []; before.split('\n').forEach((line, i) => { if (line.trim() === first) hits.push(`${i + 1}: ${JSON.stringify(line)}`); });
  return hits.length ? `。首行去空白后在文件中可匹配 ${hits.length} 处，实际行（引号内为真实内容与缩进）：\n${hits.slice(0, 5).join('\n')}\n请按实际行的真实缩进重试，或改用不含行首空白的唯一子串。` : '';
}
async function change(path: string, display: string, operation: 'create'|'edit'|'delete', before: string|null, action: () => Promise<void>): Promise<ToolResult> { await action(); const after = operation === 'delete' ? null : await fs.readFile(path, 'utf8'); return diff(display, before, after, operation); }

// 各会话共用路径队列，撤销备份、写回和差异计算都在同一次操作内完成。
const fileTails = new Map<string, Promise<void>>();

function byPath<T>(action: (path: string, args: Record<string, unknown>, ctx: ToolContext) => Promise<T>) {
  return async (args: Record<string, unknown>, ctx: ToolContext) => {
    const path = absolutePath(String(args.path));
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    const previous = fileTails.get(key);
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    fileTails.set(key, tail);
    try {
      await previous;
      ctx.signal?.throwIfAborted();
      return await action(path, args, ctx);
    } finally {
      release();
      if (fileTails.get(key) === tail) fileTails.delete(key);
    }
  };
}

export function registerFilesystemTools(registry: ToolRegistry) {
  const text = {type:'string'};
  registry.register({name:'read', description:'Read a UTF-8 text file or view an image (PNG, JPEG, WebP, GIF) by absolute path. Optional line range applies to text only. Images are returned as visual content.', parameters:params({path:text,startLine:{type:'integer'},endLine:{type:'integer'}},['path']), execute: byPath(async (path, args) => {
    const mimeType = mimeFromPath(path);
    if (mimeType && SUPPORTED_IMAGE_MIME.has(mimeType)) {
      const limit = maxBytesForMime(mimeType);
      if ((await fs.stat(path)).size > limit) throw new Error(`图片超过 ${limit / 1024 / 1024} MB：${path}`);
      const data = await fs.readFile(path);
      if (data.length > limit) throw new Error(`图片超过大小限制：${path}`);
      return { text: `图片：${path}`, image: { mediaType: mimeType, data: data.toString('base64') } };
    }
    const value = await fs.readFile(path, 'utf8');
    const lines = value.split(/\r?\n/); const start = Math.max(1, Number(args.startLine ?? 1)); const end = Math.min(lines.length, Number(args.endLine ?? lines.length));
    // 行号与内容必须用制表符分隔：空格分隔符会被模型并入行首缩进（缩进 +2），构造出的 edit oldString 永远匹配不上
    return lines.slice(start - 1, end).map((line, i) => `${String(start+i).padStart(6)}\t${line}`).join('\n');
  })});
  registry.register({name:'write', lazy: true, summary: '创建或覆盖文件', description:'Create or overwrite a UTF-8 text file by absolute path.', parameters:params({path:text,content:text},['path','content']), execute: byPath(async (path, args, ctx) => {
    let before: string|null = null; try { before = await fs.readFile(path, 'utf8'); } catch {}
    // 撤销钩子必须在写入前执行（备份的是原内容）
    await (before === null ? ctx.undo?.recordCreate(path) : ctx.undo?.recordEdit(path));
    return change(path, path, before === null ? 'create' : 'edit', before, async () => { await fs.mkdir(dirname(path), {recursive:true}); await fs.writeFile(path, String(args.content), 'utf8'); });
  })});
  registry.register({name:'edit', lazy: true, summary: '替换文件内容，支持行首缩进容错', description:'Replace a string in a UTF-8 text file by absolute path. Exact match is preferred; if absent, whole-line matching tolerates leading indentation differences and preserves the file indentation. Multiple matches require replaceAll:true.', parameters:params({path:text,oldString:text,newString:text,replaceAll:{type:'boolean'}},['path','oldString','newString']), execute: byPath(async (path, args, ctx) => {
    const raw = await fs.readFile(path, 'utf8');
    // read 展示时已把 CRLF 归一化为 LF，模型构造的 oldString 只会含 \n：统一在 LF 视图上匹配，写回时还原文件原换行风格，否则 CRLF 文件的多行替换永远匹配不上
    const crlf = raw.includes('\r\n'); const before = raw.replaceAll('\r\n', '\n'); const old = String(args.oldString).replaceAll('\r\n', '\n'); const replacement = String(args.newString).replaceAll('\r\n', '\n');
    const merged = replaceEditTarget(before, old, replacement, args.replaceAll === true);
    if (merged === null) throw new Error(`Edit target was not found${editHint(before, old)}`);
    const after = crlf ? merged.replaceAll('\n', '\r\n') : merged;
    await ctx.undo?.recordEdit(path);
    await fs.writeFile(path, after, 'utf8'); return diff(path, before, merged, 'edit');
  })});
  registry.register({name:'delete', lazy: true, summary: '删除文件', description:'Delete a file at an absolute path.', parameters:params({path:text},['path']), execute: byPath(async (path, args, ctx) => {
    const before = await fs.readFile(path, 'utf8'); await ctx.undo?.recordDelete(path); await fs.unlink(path); return diff(path, before, null, 'delete');
  })});
}
