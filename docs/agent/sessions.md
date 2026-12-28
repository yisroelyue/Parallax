# 会话、上下文与数据存储

修改会话协议、清空、落盘、上下文、Bot 唤醒、定时任务或记忆前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 会话存储与清空

主 Agent 保留一条当前会话；Bot 的执行按 Bot 对话、具体 Task 或一次性执行隔离，原文、请求报文与日志同生命周期。会话型 Bot 各自拥有一条当前会话。

## Task 与一次性执行

- Bot 协议的 `interactionType` / `agentVisible` 定义见 [Bot 文档](./bots.md#任务类型与-agent-可见性)。Task 类型唯一来源为 `src/shared/task-protocol.ts`；`BotTaskRecord` 只有 `id / botId / title / createdAt`，没有完成、归档或重新打开状态；用户可以随时继续或删除。
- 实体 key 为 `agent`、`task:<botId>:<taskId>`、`run:<botId>:<executionId>`。shared `SessionEntity` 的 Bot 实体保留 `kind: 'bot' / id: botId`，再携带 `taskId` 或 `executionId`，通信参与者仍用 `bot:<id>`。裸 `bot:<id>` 只表示发起 Bot 调用的模板入口，不表示一条可继续的会话。
- 会话型实体为 `conversation:<botId>`，使用 `sessions/bot/<botId>/current.json` 恢复当前会话，清空切换指针。直聊、委托和后台共用这条对话，不接受 taskId，不进入任务页。委托通知携带本轮完整答复。旧资讯 Task 目录保留，列表不再载入。
- 任务型 Bot 首次调用创建 UUID Task；继续时必须带原 `taskId`，不按 Bot 自动选择最近任务。同一 Bot 的不同 Task 分别保存消息、上下文、附件、日志、轨迹与 CLI 连接；执行器按具体实体串行，全局并发上限仍为 4。
- Task 数据在 `sessions/task/<taskId>/`（`PARALLAX_PATHS.tasksDir`）。根 `task.json` 保存 `{ version: 1, task, sessionId }`，`sessionId` 指向其下的当前时间戳会话目录；手动清空会更新指针，旧目录原地保留。主进程启动读取任务及指针，之后列表查询使用内存索引，由创建和删除链路维护，不反复扫描任务目录；执行状态统一从空闲开始，不恢复正在执行的回合、提问或内存队列，不自动重跑。
- Task 不参与一小时空闲清空；主 Agent 沿用原规则。
- 一次性 Bot 每次生成独立 UUID 执行，不创建 Task、不复用历史；诊断数据在 `sessions/once/<executionId>/<时间戳>/`（`PARALLAX_PATHS.onceDir`），包含原文、轨迹、日志及附件。完成、失败与取消都通过 `bot.result` 推送一条 `BotResultNotice`，不写主 Agent 内部通知、不唤醒主 Agent；`notify_agent` 在一次性执行内不送达。
- 一次性结果由渲染层独立展示态消费，按执行 ID 去重；在对话卡的消息列表末尾临时展示，发送下一条消息或清空时移除，不写主对话记录、不从磁盘恢复展示。`agentVisible` 不改变这一规则。
- 用户入口：输入框开头 `@Bot名称 内容` 直接调用 Bot，不先送入主 Agent；资料窗口默认展示待办页，任务页卡片显示 Bot 头像、名称与功能标签、创建时间、任务正文及完整任务 ID，点击主体后打开继续，右下角垃圾桶图标经卡片内二次确认后调用 `tasks.delete`；对话卡的任务详情也显示同一个任务 ID。任务卡片不显示状态。任务页先订阅再加载列表，并在 `task.changed` 事件后更新，不定时轮询；任务存储在持久任务创建或删除落盘后统一通知，由运行时转发，覆盖直聊、Agent 委托和定时任务入口，一次性执行不触发列表变更。`bots.prepare(botId, title)` 预创建任务或执行实体，`tasks.list/delete/open` 管理 Task，新增 IPC 仍经 `toPlain()` 约定传参。
- Agent 入口：`delegate_to_bot({ botId, task, taskId?, context?, wakeAgent? })` 返回委托 ID、任务类型及持续性任务的 `taskId`；`list_tasks` 列出可见 Bot 的任务，`read_task({ botId, taskId, limit? })` 读取完整消息。旧 `read_bot_session` 移除。
- 删除 Task 先取消并等待在途回合、回收 CLI、等待日志与轨迹落盘，再在会话写锁内删除目录与指针，防止晚写重建。删除用户 Bot 前核对其所有执行是否空闲，并删除所属 Task。

## 共用会话存储

上下文预览的原文回放与压缩共用 runtime 会话锁；存在压缩摘要时不再回放旧原文。压缩完成后刷新已打开的上下文预览。

- 协议与事件：外层 `sessionId` 就是实体 key；`chat.start` 只带消息、`clientMessageId`、附件与 LLM 配置，不带 history，Bot 直聊也走它。共用事件为 `session.changed` / `session.message` / `session.question` / `session.log` / `session.cleared`；手动恢复历史使用独立的 `session.restored` 事件，渲染层丢弃旧代次、草稿与排队并重读原会话快照（不改变清空事件语义），另有一次性 `bot.result`、任务管理 `task.changed / task.open` 及 `schedule.fired / schedule.error`。
- IPC：`session.current(entityKey)`、`session.list()`、`session.trace(entityKey)`、`session.logs(entityKey, limit?)`、`session.clear(entityKey)`、`session.context(entityKey)`（Agent 与 Bot 共用）；`session.agentHistory()` 列出主 Agent 非空历史，`session.restoreAgent(sessionId)` 手动恢复；`session:save`、`archive:*`、`bots:runs/history/run:events/run:trace` 已删除，`bots:list/delete/rules*` 保留。

- 所有会话统一保存在 `sessions/` 下：主对话在 `chat/`、持续任务在 `task/`、一次性任务在 `once/`；Task 与一次性任务的下层结构见上节。实体目录下直接是时间戳会话目录 `<YYYYMMDD-HHmmss-SSS>/`（同一毫秒冲突时追加 `-2`、`-3`），没有 `current/` / `history/` 包装层。
- 会话目录内容：
  - `meta.json`：`{ version, id, entity, startedAt, endedAt?, endReason? }`；清空或切换历史时给旧会话写 `endedAt` 与 `endReason: 'manual' | 'idle' | 'switch'`；
  - `conversation.json`：`{ version, sessionId, messages }` 全量原文，消息带绝对 `turn`，不裁剪；
    CLI 用户消息可带 `cliRequest`，用于保存真实工作目录与转发正文，具体契约见 [Bot 文档](./bots.md#工具执行过程)；原始 `content` 仍保留用户输入。
  - `requests.jsonl`：该会话每次 LLM 请求/回复，一行一条，沿用 TraceRecord 的脱敏与单条 4MB 上限；
  - `logs.jsonl`：`SessionLogEntry`（session/tool/file/memory/error/question/answer/notice/llm），一行一条，`seq` 严格递增；
  - `attachments/`（消息附件）、`files/`（当前预留）、`screenshots/`（桌面截图）、`tmp/`（Bot 临时目录，经 `{{PARALLAX_TEMP_DIR}}` 传给规范）。
- 主 Agent 当前会话 id 只保存在主进程内存 Map（`storage/session-store.ts`）；Task 的指针同时写入 `task.json`，重启重读。会话 id 本身就是写入守卫：清空/换会话后，旧回合的晚到写入按文件里的 `sessionId` 判定并整次丢弃。
- 主进程是会话唯一写者：渲染层不再 `session:save`，只经 `session.current` 读快照、`session.logs/trace` 读只读数据；本地只保留乐观显示的用户消息、流式草稿、提问卡与输入历史。
- 渲染层 `chat.ts` 按实体 key 隔离消息、日志、状态与提问；`chat.state` 仍代理当前实体，消息列表通过自身的实体 key 读取各自状态。已加载实体的后台事件更新对应缓存，清空使对应视图代次失效；切换读取捕获目标 key，乱序响应不改变最新选择，读取期间有会话事件时重读，避免旧快照覆盖新消息。消息列表缓存与切换交互见 [主界面布局与交互](./ui.md)。
- 附件：`persistAttachments(entityKey, items)` 写当前会话 `attachments/`，消息只存相对路径；主进程 `resolveSessionAsset(entityKey, localPath)` 统一解析（缩略图、原始内容、打开文件都走它），附件相关 IPC 均带 entityKey。发送时渲染层先落盘、`chat.start` 随后把同一附件再写一次，写入统一用「临时文件 + rename」原子替换，避免缩略图/读原图请求读到被截断的半成品。
- 清空 = 旧目录原地保留 + 立即新建一个时间戳目录：先取消该实体在途请求、提问与排队，再写旧 `meta.json`、建新目录，最后推 `session.cleared`。`/clear` 与输入坞清空按钮同一条链路；空闲清空同样走这里，只是 `endReason: 'idle'`。CLI Bot 在新建会话目录前回收旧客户端；重启恢复 Task 与原生 CLI 新连接的边界见 [CLI 代理分工与结果返回](./bots.md#cli-代理分工与结果返回)。
- 只有主 Agent 挂内存空闲计时（不落盘时间戳）：用户消息（`chat.start`、`user.answer`）后重新计时，满 1 小时且当前 `idle` 就新建会话；自动回合不计；忙碌或等待回答时改为每 5 分钟复查（`PARALLAX_SESSION_IDLE_MS` 可缩短，测试用）。主 Agent 重启后默认不自动恢复旧会话；用户可在主对话底部点击「打开会话历史」，按标题或 ID 搜索并选择一条旧会话恢复续聊。空记录与损坏记录不进入列表；恢复只在主 Agent 空闲且无在途回合或通知写入时进行，否则提示先等待或停止。恢复沿用原会话目录，附件、日志、轨迹和后续消息继续归属原会话；重置 runtime 缓存，从落盘原文重建上下文，压缩摘要与按需工具激活状态不恢复。恢复后重新开始一小时空闲计时。Task 的恢复见上节。
- 实体状态只有 `idle` / `running` / `waiting_user`，供联系人面板与当次会话展示；重启后状态回到 `idle`。
- Bot 回合收尾时，在 `idle` 状态事件之前通过 `session.message` 推送本轮已落盘的助手消息（包括工具步骤与失败结果），直聊和后台委托共用该链路；渲染层按消息 ID 合并，后台结果无需再次发送消息即可显示。推送前核对当前会话与本轮用户消息，清空后的旧回合不更新新视图。
- 请求形态恒为「system 前缀 + 按时间顺序追加的完整对话」：system 前缀固定顺序为 内置提示词 → 系统信息 → 工具索引 → 自定义（用户版系统提示词）→ `/compact` 摘要 → Bot 清单 → 偏好块（全量）；按「变化频率 ÷ 体积」从低到高排列，由签名控制重建，段内保持稳定。`previewMessages` 返回当前消息快照，保证「查看上下文」与实际请求一致。**Bot 清单常驻前缀**（`buildBotCatalogBlock`，只含可见 Bot 的 id、去重名称、简短标签（无标签时取描述）和一次性标记，不含工具与运行状态）；**Bot 状态不注入前缀**，需要时由 `read_task` 按需读取。
- 应用事件用 **user 角色 + `internalEvent` 标记**（不是 system，否则必须提到前缀之后、打断历史缓存）：主 Agent 收到的是持续性 Bot 委托完成、有效的 `notify_agent` 上报与定时任务等通知；Task 结果只写自己的会话，主 Agent 上下文只多一条应用通知。一次性执行不走这条链路。Bot 模型请求由自己的 system 规范 + 该 Task 历史组成，不出现 `@Bot` 前缀或主对话历史。
- Bot 提示词由「系统规范 + 系统信息 + Bot 身份行 + 规范文件」组成（`BotManager.buildPrompt`）。
- Codex、Claude 直连绕过上述 Bot 模型请求，通过常驻连接由 CLI 独立维护上下文；Parallax 保存用户原文与 CLI 最终答复，正文增量直接进入对话草稿。停止优先中断当前轮而保留进程，清空后晚到增量仍受会话守卫限制；具体连接、目录与上下文边界见 [CLI 代理分工与结果返回](./bots.md#cli-代理分工与结果返回)。
- 任务型与会话型 Bot 唤醒：`delegate_to_bot({ botId, task, taskId?, context?, wakeAgent? })` 立即返回 `{ botId, botName, delegationId, status, wakeAgent }`；用户回合 `wakeAgent` 默认 true，自动回合默认 false。成功、失败和取消（含排队取消）都保存结果通知，再按策略唤醒。`notify_agent({ message, wakeAgent? })` 默认只保存进度，显式 true 才请求唤醒。`channel.ts` 合并短时间内的通知，主 Agent 空闲时用 `resumeInternal` 消费已有上下文，不重复追加输入；忙碌/等待回答时排队，停止/取消提问/清空使待唤醒与旧委托的唤醒资格失效。旧会话结果不进入新会话。后台答复经 `session.message` 推送，输入坞按实体状态显示停止按钮。`npm run test:wake` 验证此链路和消息兼容。
- 定时任务：`schedule_wake` 写 `~/.parallax/schedule/schedule.json`，`scheduler.ts` 到点回调 `target`——`bot` 直接调 `BotManager.send` 起一个 Bot 会话回合，`agent` / `user` 走内部事件回合（`target: 'user'` 只允许直接转达，不给工具）；到点后 Agent 的答复作为普通助手消息落盘显示；先落盘 `firedAt` 再执行（宁可漏一次不重复），应用没运行时不触发，下次启动按 `missedPolicy` 补发或跳过，电源恢复时重新对齐。
- Bot 自有后台脚本不走上述单次调度器，通过 `ctx.send` 继续指定 Task 或该 Bot 的固定对话；不自动新建 Task，不跨 Bot，也不唤醒主 Agent。业务规则与恢复策略由 Bot 自己维护，详见 [Bot 后台脚本](./bots.md#后台脚本与热重载)。
- 记忆注入不做按轮检索：偏好全量注入；长期资料（reference）不注入，由 Agent 调用 `list_memories` 主动查。记忆库 `~/.parallax/memory/memory.sqlite`（`node:sqlite` 动态 import，加载期间仅过滤 SQLite 的实验性警告，失败降级不影响对话）；近重复合并、`supersedes` 标记取代。
- 记忆只有两类：`preference`（偏好，仅当用户明确要求记住时才写）、`reference`（密码/账户/路径/项目结构等长期资料，允许明文）。旧分类 `activity` / `constraint` / `fact` / `decision` 在打开记忆库时清除，不做迁移。工具、用户与主 Agent 写入走同一实现；没有归档抽取，记忆使用规则直接写在 `AGENT_SYSTEM_PROMPT`。

## 数据

工具实时过程复用 `logs.jsonl` 与 `session.log`，不新增独立文件或 IPC 通道；运行中可用日志中的过程快照恢复展示，结束后读取原消息的 `ToolEvent.progress`。过程只作展示，不参与历史到模型上下文的转换。详见[Bot 工具执行过程](./bots.md#工具执行过程)。

普通会话型和任务型 Bot 按实体保留内存消息，校验会话目录 ID 和连续轮次后追加新输入，每轮刷新系统规范和工具。首次加载、重启、失败或取消后从原文恢复，按调用 ID 配对工具参数和结果，保留错误，排除过程快照和截图载荷。清空、删除任务或销毁运行时释放缓存，一次性执行结束即释放。

会话详情弹窗对主 Agent 和普通 Bot 提供「上下文 / 轨迹 / 日志」三个页签；Codex、Claude 直连只提供「上下文 / 日志」，隐藏轨迹，均默认打开上下文。复制、刷新与展示预算共用同一实现。上下文按实体读取：Agent 使用 `previewMessages`，普通 Bot 优先读取内存中的实际消息与白名单工具，无缓存时从当前会话原文与规范重建；CLI 可见范围见 [Bot 文档](./bots.md#cli-代理分工与结果返回)。查看不会创建 Bot 会话；尚未创建会话时，规范里的 `{{PARALLAX_TEMP_DIR}}` 保留占位符，首次执行才替换为实际目录。清空后不再展示旧会话的执行中上下文。

所有用户数据在 `~/.parallax/`（路径常量见 `src/main/storage/paths.ts`）：主会话、Task、一次性诊断的根目录见本页上节；`bots/<id>/` 容纳 Bot 定义与持久数据（`bot.json`、工具、规范、头像与 `data/`）；其余包括 `memory/`、`browser/`、`setting/`、`todo/`、`undo/`、`schedule/`、`artifacts/`、`token-usage/` 等目录。`log/` 只放应用运行日志。

密码本文件统一保存在 `setting/parallax_vault.json`，读写均使用 `PARALLAX_PATHS.vaultFile`；已有根目录下的 `parallax_vault.json` 需手动移入 `setting/`，不自动迁移。

全局制作临时目录 `PARALLAX_PATHS.tmpDir`（`~/.parallax/tmp/`）在每次应用启动取得单实例锁后、注册 IPC 与启动 Agent 前清空并重建；清理失败记录警告并继续启动。已交付的 `artifacts/` 成品与各会话内的 `tmp/` 不受影响；再次启动已运行的应用只唤出窗口，不触发清理。测试模式通过 `PARALLAX_TEST_HOME` 清理隔离数据根下的同名目录。

旧数据不写迁移代码：旧 `conversation/`、`bot-conversation/`、`bot-data/`、`bot-rules/` 与旧的用户 Bot 定义不再读取，可手动删除（`paths.ts` 里仍保留旧目录常量与辅助函数，但业务已不再读写）。`log/` 仍是当前应用日志目录，不要删。

自动化测试经 `PARALLAX_TEST_HOME` 环境变量覆盖数据根，全部落在 `testing/report/run-*/home/` 隔离目录，不碰真实用户数据。
