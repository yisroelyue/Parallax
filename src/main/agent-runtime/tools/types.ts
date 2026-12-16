import { AgentQuestion } from '../protocol.js';
import type { SessionEntity } from '../../../shared/session.js';

/** 宿主注入的文件撤销钩子：写类工具执行前记录原内容，供 /rollback 使用。 */
export interface FileUndoHooks {
  recordEdit(path: string): Promise<void> | void;
  recordCreate(path: string): Promise<void> | void;
  recordDelete(path: string): Promise<void> | void;
}

export interface ToolContext {
  /** 调度器绑定的当前工具调用标识，供 Bot 工具关联执行过程。 */
  toolCallId?: string;
  sessionId: string;
  requestId: string;
  parentTurn?: number;
  /** 自动回合派生的委托默认不再次唤醒；停止/清空后使旧委托的唤醒资格失效。 */
  automaticTurn?: boolean;
  /** 仅本轮用户原文，内部通知不提供。 */
  userMessage?: string;
  wakeSignal?: AbortSignal;
  /** 当前会话实体与当前会话目录（截图/临时文件写这里） */
  entity?: SessionEntity;
  sessionDir?: string;
  signal?: AbortSignal;
  /** Bot 工具白名单；主 Agent 不传此字段。 */
  allowedTools?: readonly string[];
  /** Bot 任务作用域标记：Bot 任务执行时由调度器置 true，主 Agent 回合不设置。 */
  botScope?: boolean;
  askUser?: (questions: AgentQuestion[]) => Promise<string[][]>;
  undo?: FileUndoHooks;
  /** 本步请求实际暴露的工具名集合（含已激活的 lazy 工具）；Bot 作用域不设置。 */
  availableTools?: Set<string>;
  /** load_tools 专用：把 lazy 工具标记为已激活，返回实际生效的工具名。 */
  activateTools?: (names: string[]) => string[];
}
export interface ToolChange { path: string; operation: 'create' | 'edit' | 'delete'; diff: string; additions: number; deletions: number; truncated?: boolean; }
export interface ToolResult { output: unknown; changes?: ToolChange[]; }
/** 带视觉载荷的工具结果；图片只进入当前 LLM 请求，不写入过程日志。 */
export interface ImageToolOutput {
  text: string;
  image: { mediaType: 'image/png' | 'image/jpeg'; data: string };
}
export function isImageToolOutput(value: unknown): value is ImageToolOutput {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (typeof item.text !== 'string' || !item.image || typeof item.image !== 'object') return false;
  const image = item.image as Record<string, unknown>;
  return (image.mediaType === 'image/png' || image.mediaType === 'image/jpeg') && typeof image.data === 'string';
}
export interface ToolDefinition {
  name: string; description: string; parameters: Record<string, unknown>;
  /** 应用内部工具：只在自动/内部回合中暴露，用户对话与 Bot 会话都不可见（当前无此类工具） */
  internalOnly?: boolean;
  /** 只给 Bot 的工具：主 Agent 的工具列表里永不出现，只在 Bot 作用域注册表里可用 */
  botOnly?: boolean;
  /** 独占组：同一批工具调用中，同组工具按声明顺序串行执行，不与同组其他调用并行 */
  exclusiveGroup?: string;
  /** 只在用户发起的回合暴露：定时任务等自动回合的主 Agent 工具列表里不可见 */
  userTurnOnly?: boolean;
  /** 不常用工具：默认不进请求的 tools 数组，只在 system 前缀的「工具索引」里出现；
   *  模型调用 load_tools 激活后本会话内一直可用。Bot 作用域不启用（白名单内全量注入）。 */
  lazy?: boolean;
  /** 工具索引里的一句话说明（比完整 description 短）；lazy 工具应提供。 */
  summary?: string;
  execute?: (args: Record<string, unknown>, context: ToolContext) => Promise<unknown>;
}
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly groups = new Map<string, { summary: string; names: string[] }>();
  register(tool: ToolDefinition) {
    if (this.groups.has(tool.name)) throw new Error(`工具名称与工具组冲突：${tool.name}`);
    this.tools.set(tool.name, tool);
  }
  /** 工具组只保存成员名；定义、权限和执行仍以单个工具为准。 */
  registerGroup(name: string, summary: string, tools: ToolDefinition[]) {
    if (!tools.length) throw new Error(`工具组不能为空：${name}`);
    if (this.groups.has(name) || this.tools.has(name) || tools.some(tool => tool.name === name)) throw new Error(`工具组名称冲突：${name}`);
    for (const tool of tools) this.register(tool);
    this.groups.set(name, { summary, names: tools.map(tool => tool.name) });
  }
  /** 配置入口接受工具名或组名；展开后去重，未知名称保留给原有校验处理。 */
  expandNames(names: readonly string[]): string[] {
    return [...new Set(names.flatMap(name => this.groups.get(name)?.names ?? [name]))];
  }
  /** 取单项定义：Bot 作用域注册表用它复制白名单内的共享工具。 */
  get(name: string): ToolDefinition | undefined { return this.tools.get(name); }
  /** 全部已注册工具名（含内部工具与 Bot 专用工具），用于未知工具校验。 */
  names(): string[] { return [...this.tools.keys()]; }
  /** Bot 可声明的共享工具名：不含内部工具（finish_silently 等）。 */
  botToolNames(): string[] {
    return [...this.tools.values()].filter(tool => !tool.internalOnly).map(tool => tool.name);
  }
  /** includeInternal 只由内部事件回合传 true；botOnly 工具永远不会出现在主 Agent 的列表里。
   *  includeUserTurnOnly 为 false 时过滤掉 userTurnOnly 工具（自动回合不暴露仅用户回合可用的能力）。
   *  activated 为本会话已加载的 lazy 工具；不传表示不做 lazy 过滤（Bot 作用域、上下文视图）。 */
  definitions(includeInternal = false, includeUserTurnOnly = true, activated?: ReadonlySet<string>) {
    return this.collect(includeInternal, false, includeUserTurnOnly, activated);
  }
  /** Bot 作用域注册表专用：包含 botOnly 工具（如 notify_agent），lazy 工具全量注入。 */
  definitionsForBot() {
    return this.collect(false, true, true);
  }
  /** system 前缀「工具索引」：只给懒加载工具的名字和一句话说明。 */
  lazyIndex(): Array<{ name: string; summary: string }> {
    const visibleGroups = [...this.groups].filter(([, group]) => group.names.every(name => {
      const tool = this.tools.get(name);
      return tool?.lazy && !tool.internalOnly && !tool.botOnly;
    }));
    const grouped = new Set(visibleGroups.flatMap(([, group]) => group.names));
    const groups = visibleGroups.map(([name, group]) => ({ name, summary: `${group.summary}（工具组：${group.names.join('、')}）` }));
    return [...[...this.tools.values()]
      .filter(tool => tool.lazy && !tool.internalOnly && !tool.botOnly)
      .filter(tool => !grouped.has(tool.name))
      .map(tool => ({ name: tool.name, summary: tool.summary ?? tool.description })), ...groups];
  }
  private collect(includeInternal: boolean, includeBotOnly: boolean, includeUserTurnOnly: boolean, activated?: ReadonlySet<string>) {
    return [...this.tools.values()]
      .filter(tool => (includeInternal || !tool.internalOnly) && (includeBotOnly || !tool.botOnly) && (includeUserTurnOnly || !tool.userTurnOnly) && (!tool.lazy || !activated || activated.has(tool.name)))
      .map(({name, description, parameters}) => ({name, description, parameters}));
  }
  async execute(name: string, args: Record<string, unknown>, context: ToolContext) {
    if (context.allowedTools && !context.allowedTools.includes(name)) throw new Error(`Bot 无权调用工具：${name}`);
    if (context.availableTools && !context.availableTools.has(name)) {
      throw new Error(`工具「${name}」尚未加载，请先调用 load_tools 加载`);
    }
    const tool = this.tools.get(name);
    if (!tool?.execute) throw new Error(`Tool '${name}' is not implemented`);
    return tool.execute(args, context);
  }
}
