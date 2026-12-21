# Agent 运行时与工具

修改 LLM 循环、工具注册、调度、权限或按需加载前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## agent-runtime 内部结构

Bot 委托按 interactionType 分流。任务型续办指定 taskId，会话型按 Bot 续聊，无状态每次独立执行。见[会话文档](./sessions.md)。

`src/main/agent-runtime/`，主进程内嵌、函数调用驱动。宿主入口是 `service.ts`（由 `main/services/agent-host.ts` 消费）：

- `core.ts` — `createAgentCore`：组装 ToolRegistry、注册全部工具、创建 Bot 会话执行器与调度器
- `channel.ts` — `createAgentChannel`：Client/ServerMessage 分发、按实体挂起提问（ask_user）与在途请求管理；`chat.start` 将 Bot 实体转交 `BotManager.send`；清空会话时经 `cancelEntity` 中止该实体所有在途请求；用户取消提问（`question.cancel`，提问卡 Esc）＝ 不回答，直接终止提问方本轮，不把空答案交回模型；点击停止（`chat.cancel`）也走同一条收口。取消代表用户另有想法，回合按 `agent.cancelled` 正常收口、只记一条 notice，不写错误日志、不回 `agent.error`，界面不显示失败态（Bot 委托同理记为 `cancelled` 而非 `failed`）
- `protocol.ts` — 协议转发别名 + `reply()`（字段定义唯一来源在 `shared/agent-protocol.ts`）
- `trace-log.ts` — 请求报文的唯一读写入口：当前会话 `requests.jsonl` 的 request/reply；负责脱敏、单条 4MB 安全阀，读取时把 `logs.jsonl` 的错误合并成 `agent.error`（「查看轨迹」）
- `session-log.ts` — 会话日志的唯一读写入口：当前会话 `logs.jsonl`，一行一条 `SessionLogEntry`（session/tool/file/memory/error/question/answer/notice/llm），长字段截断，写入串行、`seq` 严格递增
- `sessions/` — `config.ts`（上下文窗口、1 小时空闲、请求 4MB 等参数）、`session-coordinator.ts`（每实体空闲计时与手动清空，清空＝取消当前工作后新建会话）
- `agent/` — `runtime.ts`（LLM 主循环：流式补全 + 工具调度；会话为空时从当前会话原文重建）、`tool-scheduler.ts`（工具并行执行，上限 4）、`session.ts`（会话事件流）、`system-prompt.ts`（内置提示词与工具索引）、`system-blocks.ts`（偏好块、Bot 清单块）、`transcript.ts`（落盘消息 ↔ runtime 上下文的唯一转换点）
- `llm/` — `client.ts`（`streamComplete`/`complete`，OpenAI 与 Anthropic 双格式请求）、`content-adapter.ts`（统一内容块与双格式互转）、`attachment-extractor.ts`（附件文本预算：单文件 5 万字符 / 总量 12 万）
- `tools/` — `types.ts`（ToolRegistry / ToolContext / FileUndoHooks；`exclusiveGroup` 独占组、`userTurnOnly` 仅用户回合、`lazy` 按需加载）、fs-tools（绝对路径读写与删除）、shell-tools（搜索、命令执行，输出 64KB 截断 + 超时）、glob/grep-tools、bot-tools（`delegate_to_bot` 立即返回 `{ botId, botName, delegationId, status }`、`read_task / list_tasks`〈主 Agent 专属、lazy〉、`notify_agent`〈`botOnly`：Bot 执行中主动上报〉）、ask-user、desktop-tools（Windows 桌面键鼠/截图/窗口，原生实现在 `tools/desktop/native/`；以 desktop 工具组接入 Agent 并支持分配给 Bot）、browser-tools（CDP 通道；以 browser 工具组接入 Agent 并支持分配给 Bot，见 [自动化文档](./automation.md)）、memory-tools（remember/forget/list_memories）、todo-tools、schedule-tools（schedule_wake / list_scheduled / cancel_scheduled，主 Agent 专用）、bot-rules-tools（read_bot_rules / update_bot_rules，主 Agent 专属、`userTurnOnly`）、load-tools（load_tools：激活 lazy 工具）
- `bot/manager.ts` — Bot 执行器：`send(botId, text, origin, options)` 按具体 Task／一次性实体隔离执行、队列与 CLI；`options.entity / taskId` 指定继续目标，不指定则新建。持续委托经 `onDelegationComplete` 通知主 Agent，一次性经 `onResult` 只发展示事件；白名单工具、独立作用域与全局并发规则不变。持久化与生命周期以 [会话文档](./sessions.md#task-与一次性执行) 为准。
- `services/` — `bot-assets.ts`（内置/用户 Bot 头像与默认规范读取）、`bot-loader.ts`（加载唯一入口：内置 + 用户目录扫描、`bot.json` 校验、`tools.js` 热加载）、`bot-service.ts`（汇总与查找）、`bot-rules-store.ts`（规范唯一读写实现）、memory/（node:sqlite 记忆库）、`schedule-store.ts`（定时任务唯一落盘入口，`~/.parallax/schedule/schedule.json`）、`scheduler.ts`（单 setTimeout 最长一小时、到点重算，电源恢复经 `recheck()` 补算）
- `bots/` — 内置 Bot 按目录组织（`<id>/index.ts` 导出 `BotModule` + `avatar.svg` + `rules.md`，注册表 `bots/index.ts`；打包时由 `extraResources` 复制到 `resources/bots/`）

## 工具执行过程

内置文件工具 `read/write/edit/delete` 在主进程按规范化绝对路径排队，Windows 忽略大小写。主 Agent 和 Bot 共用队列，同路径按进入工具的顺序执行，失败后继续，等待期间取消的操作在轮到时跳过。不同路径可并行。队列不覆盖外部命令、其他进程或通过不同链接访问的同一文件。

主 Agent 与普通 Bot 的 system 前缀共用 `services/system-info.ts` 生成的系统信息块，包含系统名称及版本、架构、系统真实桌面地址和命令环境。通过 Node 系统 API 与 Electron `app.getPath('desktop')` 直接取得，不执行命令、不检查依赖；测试桌面使用 `PARALLAX_PATHS.home/Desktop`，与 CLI 工作目录使用同一个路径解析入口。块内不放动态时钟，避免破坏前缀缓存；上下文预览与实际模型请求使用同一生成逻辑。CLI 直连仍由各自 CLI 管理提示词。

主 Agent 与普通 Bot 的执行原则只在 `services/execution-rules.ts` 维护：不预检环境与依赖，实际缺失失败后先询问用户是否安装，明确同意后才能安装；默认信任成功结果，不重复回读验证或解压底层结构，只在用户要求或结果异常时检查相关部分；避免额外耗时操作，确实需要时先说明并询问用户。这些是提示词行为要求，不替代工具权限边界。

Codex、Claude 内置 Bot 通过 `BotModule.createCli` 在 `BotManager` 中持有独立的常驻客户端，跳过 LLM 循环、模型配置读取与工具执行链路；正文增量沿用 token 事件，最终答复沿用普通助手消息落盘／推送，不生成工具步骤。共用进程／连接生命周期实现位于 `bot/cli-process.ts`；运行时销毁向上传递异步回收，应用退出等待清理。目录选择、附件、过程日志与上下文边界见 [CLI 代理分工与结果返回](./bots.md#cli-代理分工与结果返回)。

Bot 工具过程上报使用 `BotToolContext.reportProgress`，具体契约见[Bot 工具执行过程](./bots.md#工具执行过程)。调度器为每次调用复制独立的 `ToolContext` 并绑定 `toolCallId`，避免并行调用互相串过程；运行时检查取消、真实会话 ID 与调用终态后才接收上报。

## 工具按需加载

文件工具 `read` 支持按绝对路径读取 PNG、JPEG、WebP、GIF，以视觉载荷进入模型请求，日志只保存说明；图片上限为 10MB。`edit` 优先精确匹配，失败时容错整行行首缩进差异，保留文件缩进与换行风格；正文仍须一致，多处匹配须显式 `replaceAll`，重叠匹配拒绝修改。

不常用工具（remember/forget、todo 两个、schedule 三个、Bot 规范读写两个、read_task / list_tasks、deliver_artifact、send_notification）与 browser、desktop 两个工具组标 `ToolDefinition.lazy`：

- 默认不进请求的 `tools` 数组，只在 system 前缀「工具索引」块里出现（`buildToolIndexBlock`，只放 name + 一句话 `summary`）；
- 模型调用 `load_tools`（一次最多 5 个）激活，写入会话级 `AgentSession.activatedTools`，此后本会话每步请求自动带上完整定义；
- 执行层用 `ToolContext.availableTools` 兜底：未激活的 lazy 工具直接报错，防止模型凭空调用；
- `activatedTools` 不落盘；`/clear`、`/retry`、重启后重新按需加载；
- Bot 作用域不启用 lazy：`definitionsForBot()` 全量注入；主 Agent 的自动/内部回合（Bot 委托唤醒、定时任务）与用户回合使用同一套工具，lazy 工具同样经 `load_tools` 按需加载，仅按可见性过滤 `internalOnly` 与 `userTurnOnly`（后者只在用户回合暴露）；
- 核心工具常驻：read、web_search、ask_user_question、list_memories、load_tools 和 delegate_to_bot；委托条件仅由提示词约束。
- 执行工具 write、edit、delete、grep、execute_command、web_fetch 与业务工具（记忆写入、任务、定时、通知、交付等）均按需加载。

## 联网搜索与网页读取

主 Agent 常驻提供 `web_search({ query, count? })`，按需加载 `web_fetch({ url })`，在 `tools/web-tools.ts` 注册。两者是普通函数工具，与聊天模型平台无关；用户 Bot 需要在共享工具白名单中显式声明。搜索目前通过 DeepSeek 独立 Search API 返回标题、网址、摘要、发布时间，默认 5 条、最多 10 条；读取通过 Fetch API 返回 Markdown，最多 30000 字符，超出标记 `truncated`。网页资料只作为外部信息，答复应引用实际返回的网址。

设置 → 工具 → 联网搜索中的 DeepSeek 官方 Key 对应 `AppSettings.webSearchApiKey`，与聊天模型配置独立；默认空字符串，每次调用从设置服务读取，保存或清除后无需重启。请求仅由主进程发往官方 `https://api.deepseek.com/v1/tools/search`、`fetch`，密钥不进入工具参数、结果或模型上下文。请求支持取消，60 秒超时，响应最多 2MiB；错误响应只输出本地提示和状态码，不透传服务端正文。接口规范见 [DeepSeek Search & Fetch](https://api-docs.deepseek.com/guides/search/)。

## 成品交付

按需加载工具 deliver_artifact 接收源文件绝对路径 path 和可选成品名 name（默认源文件名），支持普通文件（含二进制）。制作阶段使用临时目录，完成后每个成品调用一次。保留源文件，复制到成品目录暂存文件，成功后原子替换目标并通知。同名覆盖接入撤销钩子，失败或提交前取消不通知。同名可见或排队通知原地刷新。后续修改源文件后再次交付。用户指定其他位置时按要求存。

主 Agent 通过 load_tools 按需激活；内置 Draft、Forge、Programmer 白名单包含该工具，用户 Bot 需显式声明，Bot 白名单内仍全量注入。CLI Bot 暂不接入。目录监听仅刷新列表，直接写盘及 artifacts.add 不发通知。

## 主动通知工具

`tools/notification-tools.ts` 提供 `registerNotificationTools`，定义 `send_notification({ title, body, openMode? })`，发送桌面通知并返回通知 ID。标题最多 100 字符，正文最多 2000 字符，均不可为空；`openMode` 默认 `conversation`，打开调用方对话；资讯、公告等阅读内容使用 `content`，点击后在独立窗口查看 Markdown 正文和来源链接。复用桌面通知的可见队列和关闭交互，窗口行为见[桌面消息通知](./ui.md#桌面消息通知)。

已在 core 注册，主 Agent 通过 load_tools 按需激活，Bot 通过白名单声明且白名单内仍全量注入；内置资讯 Bot 使用它主动推送资讯。成品交付仍通过原有交付事件自动通知，与该工具独立。

## Bot 后台入口

`services/bot-background.ts` 管理每个 Bot 的后台启动、热重载、中止和退出，不解释定时业务。脚本通过宿主 `ctx.send` 进入原有 BotManager 的 Task 队列，取消信号支持单独移除排队唤醒。生命周期、脚本协议与资讯 Bot 示例统一见 [Bot 后台脚本](./bots.md#后台脚本与热重载)。现有 Scheduler 的单次提醒语义保持不变。

工具组由 `ToolRegistry.registerGroup` 定义，`expandNames` 统一展开去重。`load_tools.names` 支持组名，一次最多 5 个入口，组名展开全部成员并逐项校验权限。工具索引按组展示，也可单独加载成员；工具组与控制同批串行的 `exclusiveGroup` 分工不同。浏览器组见 [自动化文档](./automation.md)。
