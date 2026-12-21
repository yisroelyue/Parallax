import { ToolRegistry, type FileUndoHooks } from './tools/types.js';
import { AgentRuntime, AGENT_SESSION_ID } from './agent/runtime.js';
import { registerBrowserTools } from './tools/browser-tools.js';
import { registerDesktopTools } from './tools/desktop-tools.js';
import { registerFilesystemTools } from './tools/fs-tools.js';
import { registerArtifactTools } from './tools/artifact-tools.js';
import { registerShellTools } from './tools/shell-tools.js';
import { registerGlobTool } from './tools/glob-tools.js';
import { registerGrepTool } from './tools/grep-tools.js';
import { registerWebTools } from './tools/web-tools.js';
import { registerBotTools } from './tools/bot-tools.js';
import { registerAskUserTool } from './tools/ask-user.js';
import { registerMemoryTools } from './tools/memory-tools.js';
import { registerBotRulesTools } from './tools/bot-rules-tools.js';
import { registerLoadTools } from './tools/load-tools.js';
import { registerTodoTools } from './tools/todo-tools.js';
import { registerScheduleTools } from './tools/schedule-tools.js';
import { registerNotificationTools } from './tools/notification-tools.js';
import { BotBackgroundHost } from './services/bot-background.js';
import { Scheduler } from './services/scheduler.js';
import type { ScheduledTask } from './services/schedule-store.js';
import type { LlmConfig } from './llm/client.js';
import { BotManager, type BotNoticePolicy, type DelegationComplete } from './bot/manager.js';
import type { AgentQuestion } from './protocol.js';
import type { SessionEntity, SessionLogEntry, SessionStatus } from '../../shared/session.js';
import type { StoredMessage } from '../../shared/chat.js';

export interface AgentCoreOptions {
  onBotResult?: (result: import('../../shared/task-protocol.js').BotResultNotice) => void;
  onBotStatus: (entity: SessionEntity, status: SessionStatus) => void;
  onBotMessage: (entity: SessionEntity, message: StoredMessage) => void;
  onBotQuestion: (entity: SessionEntity, questionId: string, questions: AgentQuestion[]) => void;
  onBotProgress: (entity: SessionEntity, notice: string, policy: BotNoticePolicy) => void;
  onBotLog?: (entity: SessionEntity, entry: SessionLogEntry) => void;
  onDelegationComplete: (payload: DelegationComplete) => void;
  fileUndo?: FileUndoHooks;
  getLlmConfig?: () => Promise<LlmConfig | null>;
}

/**
 * Agent 核心：工具注册表 + 会话运行时 + Bot 会话执行器 + 调度器。
 * 与传输层解耦：内嵌 Electron 服务持有同一个 core，channel 只做协议翻译。
 */
export class AgentCore {
  readonly agent: AgentRuntime;
  readonly bots: BotManager;
  readonly scheduler: Scheduler;
  readonly backgrounds: BotBackgroundHost;
  private scheduleHandler: ((task: ScheduledTask) => Promise<string | void>) | null = null;

  constructor(options: AgentCoreOptions) {
    const registry = new ToolRegistry();
    registerFilesystemTools(registry);
    registerArtifactTools(registry);
    registerShellTools(registry);
    registerGlobTool(registry);
    registerGrepTool(registry);
    registerWebTools(registry);
    registerNotificationTools(registry);
    registerAskUserTool(registry);
    // 桌面与浏览器工具均由主 Agent 按组加载，Bot 需在定义里显式分配。
    registerBrowserTools(registry);
    registerDesktopTools(registry);
    registerMemoryTools(registry);
    registerTodoTools(registry);
    this.bots = new BotManager({
      registry,
      undo: options.fileUndo,
      getConfig: options.getLlmConfig ?? (async () => null),
      onStatus: options.onBotStatus,
      onMessage: options.onBotMessage,
      onQuestion: options.onBotQuestion,
      onProgress: options.onBotProgress,
      onLog: options.onBotLog,
      onResult: options.onBotResult,
      onDelegationComplete: options.onDelegationComplete,
    });
    registerBotTools(registry, this.bots);
    registerBotRulesTools(registry);
    registerLoadTools(registry);
    this.agent = new AgentRuntime(registry, options.fileUndo);
    this.scheduler = new Scheduler({ onFire: (task) => this.fireScheduled(task) });
    registerScheduleTools(registry, this.scheduler);
    this.backgrounds = new BotBackgroundHost({
      send: async (botId, input) => {
        const result = await this.bots.send(botId, input.message, 'agent', {
          taskId: input.taskId, signal: input.signal, wakeAgent: false,
        });
        return result.completion;
      },
    });
  }

  setScheduleHandler(handler: (task: ScheduledTask) => Promise<string | void>): void {
    this.scheduleHandler = handler;
  }

  private async fireScheduled(task: ScheduledTask): Promise<string | void> {
    if (task.target === 'bot') {
      if (!task.botId) throw new Error('定时任务缺少 botId');
      await this.bots.send(task.botId, task.message, 'agent');
      return `已启动 Bot 会话`;
    }
    if (!this.scheduleHandler) throw new Error('Agent 通道未就绪');
    return this.scheduleHandler(task);
  }

  private disposing?: Promise<void>;

  dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    this.scheduler.dispose();
    this.agent.reset(AGENT_SESSION_ID);
    this.disposing = this.backgrounds.dispose().then(() => this.bots.dispose());
    return this.disposing;
  }
}

export function createAgentCore(options: AgentCoreOptions): AgentCore {
  return new AgentCore(options);
}
