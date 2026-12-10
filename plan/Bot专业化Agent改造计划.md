# Bot 专业化 Agent 改造计划

## 1. 目标与已确定的产品语义

Parallax 保留一个主 Agent 和一条可见的主对话流。Bot 是能独立使用模型与工具完成任务的专业化 Agent，不是附加到主 Agent 用户消息末尾的一段技能提示词。

同一 Bot 有两种入口：

1. 用户从 Bot 面板或输入框直接调用。
2. 主 Agent 调用 Bot 委托工具。

两种入口都创建 **Bot 任务（run）**，走同一调度、状态、持久化和事件链路。主 Agent 必须知道两种入口创建的任务，并能在任务完成或失败后主动继续工作。界面不要求用户管理多套会话；Bot 的详细执行上下文留在任务内部，主对话显示任务卡和必要的结果。

**最终形态只有 Bot，没有 Skill 子系统。**现有 Skill 的指令、资源、创建、扫描、热加载、面板选择和 `@` 调用功能全部由 Bot 对应能力接管。实施期间可以先完成 Bot 链路再拆旧链路，但交付验收不保留 Skill 运行时、Skill 工具、Skill IPC、Skill 界面或 `SKILL.md` 解析兼容层。

本计划是设计与实施顺序，不修改运行时代码。后续实施必须遵守项目现有的协议唯一来源、`toPlain()` IPC 约束、`PARALLAX_PATHS` 数据隔离、撤销钩子和归档回合边界。

## 2. 当前实现与必须改动的边界

| 当前事实 | 影响 |
|---|---|
| `skill-service.ts` 扫描 `SKILL.md`；`expandSkillRefs()` 把 `@技能` 正文附在用户消息后 | 完成 Bot 路由后删除扫描与文本展开，不保留两套调用语义 |
| `channel.ts` 将所有消息强制路由到 `default` 会话 | Bot 执行与主 Agent 唤醒需要显式任务 ID 和独立运行范围 |
| `AgentRuntime.chat()` 在一个会话内串行运行，并在工具调用结束后返回 | 适合主 Agent 回合；后台 Bot 任务需要由独立调度器持有，不能占住主回合锁 |
| `messages.json` 只保存 `user` / `assistant`，归档按绝对 `turn` 裁剪 | Bot 状态事件不能伪装为用户消息；任务状态须单独持久化，再投影到对话和归档 |
| `agent:event` 经宿主广播，渲染层按请求 ID 处理流式事件 | Bot 状态推送需有独立订阅/快照补偿；界面不能仅靠一次广播恢复状态 |
| `ToolRegistry` 当前对所有工具统一注册 | Bot 工具白名单必须在执行层校验，不能只靠提示词约束 |

## 3. 设计原则

1. **任务是事实来源**：Bot 的状态和结果以主进程持久化的任务记录为准；界面卡片和 Agent 上下文都是投影。
2. **同一事件双向可见**：用户直调与 Agent 委托都会给主 Agent 生成任务事件；界面也看到同一 `runId` 的进展。
3. **主 Agent 不被 Bot 阻塞**：委托工具立即返回 `runId`；Bot 后台运行。主 Agent 可继续其他工作或显式查询任务。
4. **模型请求中途不改上下文**：Bot 事件先进入收件箱，只在主 Agent 下一个回合边界注入。
5. **结果可追溯**：摘要、完整结果、错误、产物、文件改动都可从任务记录查回；上下文只放有预算的摘要。
6. **重启可恢复可解释**：先落盘再通知；进程中断后清楚标记任务状态，未处理的完成事件仍会交给主 Agent。
7. **首版禁止 Bot 委托 Bot**：避免递归、循环唤醒和无界成本；允许主 Agent 同时委托多个 Bot，由调度器控制并发。

## 4. 总体架构

```mermaid
flowchart LR
    U[用户直接调用] --> C[Bot 任务调度器]
    A[主 Agent 委托工具] --> C
    C --> S[(任务记录与事件收件箱)]
    C --> R[Bot 运行器]
    R --> T[受限工具注册表]
    R --> S
    S --> P[界面任务卡与通知]
    S --> I[主 Agent 上下文投影]
    I --> W[主 Agent 唤醒调度器]
    W --> A
```

调度器、运行器和主 Agent 唤醒器都在主进程；渲染层只提交请求、展示快照与订阅状态。LLM 配置由主进程读取当前 profile，Bot 清单不保存 API Key。

### 4.1 Bot 定义

目录建议为 `~/.parallax/bots/<botId>/`，系统预设 Bot 由打包资源目录提供。每个目录含 `BOT.md`，可附带模板、脚本等资源；运行时只识别 Bot 格式，不解析 `SKILL.md`。Bot 定义、任务与事件类型统一放在 `src/shared/bot-protocol.ts`，主渲染两端只引用这一份。

| 字段 | 用途 |
|---|---|
| `id`、`name`、`description`、`icon` | 稳定身份与面板展示；任务引用稳定 ID，不依赖可变名称 |
| `instructions` | Bot 的职责、工作方法和输出要求 |
| `tools` | 可调用工具白名单；执行前校验 |
| `resourcesDir` | Bot 自带资源的绝对路径，由扫描器解析，不接受渲染层传入 |
| `modelProfileId?` | 可选；首版缺省使用当前 profile，后续再开放配置 |
| `maxSteps`、`timeoutMs` | 单次任务的执行上限；首版使用固定默认值并在定义中允许更严格的值 |

扫描、解析和 watcher 仍集中在 `agent-runtime/services/` 的单一服务中。用户目录同名覆盖系统预设的规则沿用现状。清单变更只影响**新任务**；运行中的任务持有启动时的定义快照。

### 4.2 Bot 任务记录

每次调用创建不可复用的 `runId`，记录结构至少包括：

```ts
interface BotRun {
  runId: string
  botId: string
  origin: 'user' | 'agent'
  parentTurn: number
  parentRunId?: string
  task: string
  status: 'queued' | 'running' | 'waiting_user' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  createdAt: string
  startedAt?: string
  finishedAt?: string
  summary?: string
  result?: string
  error?: { code: string; message: string }
  artifacts?: Array<{ path: string; kind: string }>
  fileChanges?: Array<{ path: string; operation: string }>
}
```

`parentTurn` 指向发起任务时的主对话回合；用户直调时是该用户消息所属回合，Agent 委托时是调用工具的回合。`parentRunId` 只用于用户明确接着上一个 Bot 任务追问，首版不允许 Bot 自己创建子任务。

任务详情和执行日志存于 `PARALLAX_PATHS` 下的新 `conversation/bot-runs/` 目录；任务索引和待处理事件单独保存，必须经串行写队列与原子替换写入。大段工具输出与附件不放任务索引或主上下文。测试模式自然落到 `PARALLAX_TEST_HOME`。

### 4.3 状态机

```mermaid
stateDiagram-v2
    [*] --> queued: 创建并落盘
    queued --> running: 获得执行槽
    queued --> cancelled: 用户取消
    running --> waiting_user: Bot 请求澄清
    waiting_user --> running: 用户回答
    waiting_user --> cancelled: 用户取消
    running --> completed: 结果与产物落盘
    running --> failed: 模型、工具或超时错误
    running --> cancelled: 取消信号生效
    running --> interrupted: 进程退出或重启后恢复检查
    waiting_user --> interrupted: 进程退出或重启后恢复检查
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    interrupted --> [*]
```

终态只允许写一次。`completed` 必须有结果；`failed` 必须有错误；`cancelled` 与 `interrupted` 不伪装为执行失败。状态版本号或单调事件序号用于忽略迟到的工具回调。用户可对失败或中断任务显式重试，重试创建新 `runId` 并关联旧任务，不覆盖历史。

## 5. 统一调用流程

### 5.1 用户直接调用

Bot 面板选择或输入框 `@Bot名` 在渲染层解析成明确的 `botId`，向主进程发送 `bot.start`。原始用户消息照常进入主对话；对应任务卡立即展示 `queued/running`。主 Agent 收到“用户已启动某 Bot、任务目标、任务 ID”的内部事件，下一次上下文读取时可见。若主 Agent 正空闲，启动时可以只更新动态任务概览，不必为了 `running` 状态生成一条无意义回复；终态一定触发后续处理。

直接调用的 Bot 以单次任务为执行单位。用户追问时，界面可附带 `parentRunId`，Bot 从上次结果摘要和必要原文重建背景，不维护隐藏的无限长独立会话。主对话仍是一条流。

### 5.2 主 Agent 委托

主 Agent 使用 `delegate_to_bot({botId, task, context?})`。工具先创建并持久化任务，立即返回 `runId`、初始状态和查询方式；不等待 Bot 完成。主 Agent 可继续工作，也可调用 `get_bot_run(runId)` 查询当前状态。委托工具在 Bot 工具白名单中不可用。

Agent 对 Bot 的任务描述与背景由其显式提交；调度器只附带必要的系统规则和 Bot 定义，不默认复制整段主对话或敏感配置。Bot 要向用户提问时复用现有 `ask_user` 链路，问题显示为“某 Bot 请求补充”，答案只路由回该 `runId`。

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as 主 Agent
    participant D as 任务调度器
    participant B as Bot
    participant S as 持久化存储
    participant V as 界面
    alt 用户直接调用
        U->>D: bot.start(botId, task)
    else Agent 委托
        A->>D: delegate_to_bot(botId, task)
    end
    D->>S: 写入 queued 与 started 事件
    D-->>V: 推送任务卡
    D-->>A: 返回或登记 runId
    D->>B: 启动独立执行
    B-->>D: 进度、提问、结果或错误
    D->>S: 更新状态并写终态事件
    S-->>V: 结果通知与任务卡更新
    S-->>A: 终态事件进入待处理收件箱
    A->>S: 领取事件并继续主对话
```

## 6. 主 Agent 上下文与主动唤醒

### 6.1 进入上下文的内容

主 Agent 看到两种投影：

1. **当前任务概览**：未终结任务的 `runId`、Bot 名称、发起者、目标摘要和状态；放在动态上下文区，设数量及 token 上限。任务详情经 `get_bot_run` 按需读取。
2. **任务事件**：创建、等待用户和终态事件，带全局事件 ID、`runId`、时间、发起者和摘要。事件以“应用内部事件”身份进入主 Agent 的下一回合；不伪装成 `user`，不把 Bot 的工具轨迹整段注入。

当前系统前缀由固定提示词、压缩摘要、偏好、活动和自定义块组成。任务概览应作为**可变尾块**放在这些稳定块之后，保持前缀缓存收益。终态事件作为本次激活的内部输入，进入主会话历史与归档原文；事件摘要可被归档，但完整 Bot 任务记录独立保留。主 Agent 读取事件后，可用 `get_bot_run` 查看完整结果或产物。

### 6.2 唤醒调度规则

`completed`、`failed`、`cancelled`、`interrupted` 都写入持久化的 Agent 收件箱，并尝试触发一次主 Agent 后续回合。界面通知不等待该回合结束。

```mermaid
flowchart TD
    X[Bot 进入终态] --> P[原子保存任务结果与待处理事件]
    P --> N[立即推送界面通知]
    P --> Q{主 Agent 状态}
    Q -->|空闲且无待发用户消息| W[领取一批终态事件]
    Q -->|正在运行| H[等待当前回合结束]
    Q -->|已有用户消息排队| M[并入下一次用户回合]
    H --> W
    W --> R[启动 Agent 后续回合]
    M --> R
    R --> C{Agent 判断}
    C -->|需要后续动作| T[调用工具或回复用户]
    C -->|Bot 已完整处理| O[确认已处理事件，不重复回复]
    T --> K[保存回合与事件处理检查点]
    O --> K
```

具体规则：

- 主 Agent 的一个模型请求进行中时，不插入新消息；在 `runExclusive` 边界处理。
- 多个 Bot 在短时间内完成时，按事件序号合并为一次后续回合。每个事件只被一个回合领取。
- 若用户消息已排队，优先合并事件与该消息；Agent 一次看到最新状态，避免抢先回答过时信息。
- 唤醒回合可以调用工具、委托新任务或回复用户，但不能因“任务仍在运行”反复自动唤醒。只有新的终态事件或用户消息能再触发。
- Bot 的结果本身先显示在任务卡。Agent 若无需继续工作，应记录已处理并保持安静，避免两份重复答案；若需要跟进，发出独立的 Agent 回复并说明依据哪个 `runId`。
- 每次自动唤醒设置步数、时间和连续自动回合上限。达到上限时停止自动继续，任务结果仍留在界面和收件箱中供用户查看。

### 6.3 事件确认与崩溃窗口

收件箱事件有 `eventId`、`runId`、`kind`、`createdAt`、`deliveredTurn?`、`acknowledgedAt?`。领取事件不是删除事件：先标记交付给哪个主回合，主回合的消息与结果持久化成功后才确认。若进程在此期间退出，重启时核对主回合是否已落盘；未落盘则重新交付，已落盘则补确认。Agent 处理必须以 `eventId` 去重，保证不会重复执行有副作用的跟进。

任务与收件箱的“写入任务结果 → 写入待处理事件”需要同一串行事务边界；若使用多文件，采用可重放的事件日志与启动修复，保证不会出现“Bot 已完成但 Agent 永远不知道”。

## 7. 并发、取消与异常恢复

- Bot 调度器设全局运行上限（首版建议 2）和排队上限；主 Agent 工具并发上限 4 不直接等同于 Bot 并发。
- `delegate_to_bot` 只负责入队，所以不会占住 `tool-scheduler` 的 worker 等待完整 Bot 执行；Bot 使用独立的 `AbortController` 和运行上下文。
- Bot 的工具权限在 `ToolRegistry.execute` 前按白名单校验。文件写入仍调用现有 `undoHooks`，任务记录保存变更摘要，界面可查看和撤销。
- 用户取消 Bot 时终止 LLM、工具和待回答提问；迟到结果不得覆盖终态。
- 应用重启时扫描非终态任务。首版不自动重跑可能有副作用的任务：`running/waiting_user` 标记为 `interrupted` 并通知主 Agent；`queued` 可继续入队。用户显式重试时生成新任务。
- `/clear` 清理当前主上下文时，应取消本上下文创建的未终态 Bot 任务，作废其后续唤醒事件；已完成任务记录及既有归档仍保留。使用与归档相同的 generation 思路，防止旧任务完成后写入新上下文。
- 模型配置失效、超时、工具错误都进入 `failed`，保留可读错误和已产生的文件改动；Agent 不能把失败推断为成功。

## 8. 消息、归档、通知与界面

### 8.1 主对话与归档

主对话仍按绝对 `turn` 保存完整回合。用户直调 Bot 的输入是普通用户回合，任务卡与该回合关联；Agent 委托关联当前 Agent 回合。Bot 终态可发生在两个回合之间，因此先存在任务事件日志和收件箱，待主 Agent 的后续回合领取时再归属该回合。自动唤醒需要分配新的绝对 `turn`，即使没有新的用户输入；现有“只有用户消息增加 turn”的假设需要调整。

`messages.json` 继续保存未归档的可见消息，但消息模型需允许带 `runId` 的 Bot 任务卡/内部事件投影。归档服务在完整回合边界切分时保存“谁调用了 Bot、何时完成、结果摘要、任务 ID”，并在原文里保留关联；完整任务日志由 `bot-runs/` 管理。启动补算、历史回放和 `trimStoredMessages()` 都要识别新的回合类型与事件，避免终态事件被裁掉而尚未交给 Agent。

### 8.2 界面

- 将“技能·应用”改为“Bot·应用”，Bot 卡展示职责与可用能力；点击后进入直接调用状态。原技能区和技能入口全部移除。
- 输入坞明确显示当前调用目标；`@Bot名` 解析成结构化 `botId`，避免中文粘连或同名歧义。
- 主消息流展示任务卡：Bot 名称、发起者、目标、状态、运行时间、结果摘要、失败原因、文件改动和“查看详情/取消/重试”。
- Bot 的终态立即发送系统通知或应用内提示。Agent 后续回复单独出现，并链接到触发它的任务。
- 主进程提供任务列表/详情快照 IPC；渲染层启动或重连时先读快照，再订阅事件序号，补齐遗漏推送。IPC 参数在渲染层先调用 `toPlain()`。

## 9. 协议与代码落点

| 位置 | 计划改动 |
|---|---|
| `src/shared/bot-protocol.ts`（新增） | Bot 定义、任务、状态、事件、请求/结果类型的唯一来源 |
| `src/shared/agent-protocol.ts` | `bot.start`、`bot.cancel`、`bot.list`、`bot.get` 与 Agent 内部唤醒消息；保留现有消息语义 |
| `src/shared/chat.ts`、`types.ts`、`channels.ts` | 任务卡投影、IPC 通道、API 类型 |
| `src/main/agent-runtime/services/bot-service.ts`（新增） | Bot 扫描、解析、缓存、watcher；只读取 Bot 定义与资源 |
| `src/main/agent-runtime/services/bot-run-store.ts`（新增） | 任务和事件的持久化、状态转移、启动修复 |
| `src/main/agent-runtime/bot/`（新增） | Bot 运行器、工具白名单和任务调度 |
| `src/main/agent-runtime/tools/` | `delegate_to_bot`、`get_bot_run`；主 Agent 可调用，Bot 禁用委托 |
| `src/main/agent-runtime/channel.ts`、`core.ts`、`agent/runtime.ts` | 请求路由、后台任务生命周期、收件箱注入与自动唤醒 |
| `src/main/services/agent-host.ts`、`ipc/index.ts`、`preload/index.ts` | 主进程配置、状态广播、任务快照和控制接口 |
| `src/main/storage/conversation.ts`、`agent-runtime/services/archive/` | 新事件类型、自动回合编号、归档与恢复 |
| `src/renderer/src/windows/menu/`、`services/agent-client.ts` | Bot 面板、输入目标、任务卡、通知及重连补偿 |
| `src/main/agent-runtime/services/skill-service.ts`、`tools/skill-tools.ts`、`main/services/skills.ts` | Bot 功能接管后删除整个旧 Skill 运行链路和 demo seed |
| `assets/system_skills/`、打包资源配置、`agent-paths.ts`、`config.ts` | 将现有面向用户的系统预设逐一改写为系统 Bot，资源包改名；移除 Skill 路径配置与打包项 |
| `src/shared/types.ts`、`channels.ts`、`agent-protocol.ts`、`preload/index.ts`、`ipc/index.ts` | 删除 `ChatSkill`、`skills.*` 类型和通道，替换为 Bot API；最近使用项从 `skills` 改为 `bots` |
| `MenuApp.vue`、`SkillsPage.vue`、`panel.ts`、`commands.ts`、相关样式与图标 | 删除 Skill 页面、`@技能` 面板、`/reload-skill` 和旧文案；建立 Bot 页面与结构化调用入口 |

对外 IPC 仍只走主进程，不让渲染层直连 LLM。内部状态事件与界面广播可共用 `runId/eventId`，但界面事件不能作为任务状态的唯一来源。

## 10. Skill 功能替换与清理

本阶段目标是**彻底替换**，不是维持 Skill 与 Bot 两套系统。按以下顺序实施：

1. **转换系统预设**：逐个审阅 `assets/system_skills/` 中的预设，把所有面向用户的能力（包括纯提示词能力）改写为系统 Bot 的 `BOT.md`、工具范围和资源；“创建技能”改为“创建 Bot”，生成可运行的 Bot 定义与资源。原脚本随对应 Bot 搬入新资源目录，路径引用同步更新。仅用于验证旧 Skill 框架的 demo 由 Bot 测试用例替代。
2. **处理现有用户数据**：提供一次性迁移程序，读取旧 `~/.parallax/skills/`，把可转换内容复制到 `~/.parallax/bots/` 并生成 `BOT.md`；先检查目标同名冲突，不覆盖用户已有 Bot。迁移结果列出成功、跳过及需要人工处理的项目。旧用户目录保留为备份，不由运行时扫描，也不自动删除用户文件。
3. **切换唯一入口**：面板、输入 `@`、主 Agent 委托、创建/编辑、重载和热加载全部走 Bot 服务。`@` 必须解析为明确 `botId`，不得退回旧正文注入。
4. **删旧实现**：移除 `expandSkillRefs()`、`skill` 工具、Skill 扫描与 watcher、宿主 seed、`skills.list/reload/changed`、`/reload-skill`、`ChatSkill`、旧面板及样式、旧打包目录引用和过时测试用例。`agent-runtime/protocol.ts` 仍只做协议转发，不留下 Skill 字段定义。
5. **查残留**：全仓检查运行时代码、共享类型、构建配置、资源和用户可见文案中的 Skill 引用。历史文档及旧用户备份可保留；应用运行时只能展示和执行 Bot。新安装不创建 `~/.parallax/skills/`，升级安装完成迁移后也不再扫描它。

一次性迁移程序只用于升级用户数据，**不是运行时兼容层**。删除旧用户目录属于用户数据清理，不纳入自动升级步骤。

## 11. 分阶段实施与验收

| 阶段 | 实施内容 | 验收条件 |
|---|---|---|
| A. 协议与持久化 | 定义 Bot/Run/Event；实现状态机、事件收件箱、启动修复 | 任一状态可从磁盘恢复；重复终态与迟到回调不会改写结果 |
| B. 运行器与工具边界 | Bot 定义加载、独立运行、工具白名单、取消、提问、撤销 | Bot 能完成有工具的任务，越权工具在执行层被拒绝 |
| C. 主 Agent 委托 | `delegate_to_bot`、`get_bot_run`、后台调度和结果事件 | Agent 可委托后继续工作，并在完成时接收结果 |
| D. 用户直调与界面 | Bot 面板、结构化调用、任务卡、通知、快照补偿 | 用户直调可见状态，重启后任务卡和结果一致 |
| E. 主 Agent 主动唤醒 | 收件箱领取、批量唤醒、用户消息合并、静默确认、去重 | 用户直调与 Agent 委托的终态都会让 Agent 获知，且不重复回复或重复执行 |
| F. 归档与 Skill 替换 | 自动回合、事件归档、预设改写、用户数据一次性迁移、旧实现删除 | 重启、归档、`/clear` 后无串线、丢事件或幽灵唤醒；运行时代码、IPC、界面和打包资源没有 Skill 链路 |

每阶段先运行 `npm run typecheck`；协议或测试装备改动同时运行 `npm run typecheck:testing`。关键链路用现有测试桥做真实 LLM 用例：用户直调成功、Agent 委托成功、失败、取消、并发完成、用户消息抢先、运行中重启、归档后恢复、`/clear` 作废旧事件。测试目录必须经 `PARALLAX_TEST_HOME` 隔离，文件工具只操作一次性用例目录。

## 12. 必须守住的验收场景

1. 用户启动 Bot 后立即问主 Agent“它在做什么”：Agent 能准确报告 `runId` 和当前状态。
2. 主 Agent 委托 Bot 后继续回复；Bot 稍后完成，界面先显示结果，主 Agent 随后按结果继续处理。
3. 两个 Bot 同时完成：Agent 一次看到两个结果，不产生两轮互相打断的回复。
4. Bot 完成时主 Agent 正在流式回复：当前回复不被插入事件；结束后再处理。
5. Bot 完成与用户新消息几乎同时到达：Agent 在同一回合看到新消息和结果。
6. 终态已落盘但应用尚未推送通知就退出：重启后界面恢复状态，Agent 仍收到待处理事件。
7. 用户取消或 `/clear` 后，迟到的 Bot 回调不能写入新上下文，也不能唤醒 Agent。
8. Bot 修改文件后失败：任务卡仍显示实际文件改动，现有撤销链路可用。
9. Bot 的工具日志再长，主 Agent 上下文只接收有预算的任务摘要；需要细节时主动读取任务。
10. 全新安装只产生 Bot 目录与入口；已有用户数据升级后可在 Bot 面板看到转换成功的旧内容，`skills/` 不再参与运行。

## 13. 首版明确暂缓

- Bot 之间互相委托、多级任务树。
- 每个 Bot 独立的长期记忆库和独立会话列表。
- 自动重跑进程中断的写文件任务。
- 在 Bot 清单中保存密钥，或让渲染层直接调用 LLM。
- 仅凭提示词限制工具权限。

这些能力以后可在稳定的 `runId`、状态事件和收件箱之上扩展，不影响本计划的双入口与主动唤醒语义。
