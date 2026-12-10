# 会话、上下文与数据存储

修改会话协议、清空、落盘、上下文、Bot 唤醒、定时任务或记忆前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 会话存储与清空

每个实体（主 Agent、单个 Bot）各自一条连续会话，数据在 `~/.parallax/sessions/`；单条会话内不切段、不归档、不裁剪，原文、请求报文与日志同生命周期。

- 协议与事件：`sessionId` 就是实体 key（`agent` / `bot:<id>`）；`chat.start` 只带消息、`clientMessageId`、附件与 LLM 配置，不再带 history，Bot 直聊也走它，不再有 `bot.start/continue/cancel/get`。服务端事件为 `session.changed` / `session.message` / `session.question` / `session.log` / `session.cleared`（另有 `schedule.fired` / `schedule.error`），不再有 `bot.*` 任务事件。
- IPC：`session.current(entityKey)`、`session.list()`、`session.trace(entityKey)`、`session.logs(entityKey, limit?)`、`session.clear(entityKey)`、`session.context(entityKey)`（Agent 与 Bot 共用）；`session:save`、`archive:*`、`bots:runs/history/run:events/run:trace` 已删除，`bots:list/delete/rules*` 保留。

- 目录布局：`sessions/agent/`、`sessions/bot-<id>/`，实体目录下直接是时间戳会话目录 `<YYYYMMDD-HHmmss-SSS>/`（同一毫秒冲突时追加 `-2`、`-3`）。没有 `current/` / `history/` 包装层。
- 会话目录内容：
  - `meta.json`：`{ version, id, entity, startedAt, endedAt?, endReason? }`；清空时给旧会话写 `endedAt` 与 `endReason: 'manual' | 'idle'`；
  - `conversation.json`：`{ version, sessionId, messages }` 全量原文，消息带绝对 `turn`，不裁剪；
    CLI 用户消息可带 `cliRequest`，用于保存真实工作目录与转发正文，具体契约见 [Bot 文档](./bots.md#工具执行过程)；原始 `content` 仍保留用户输入。
  - `requests.jsonl`：该会话每次 LLM 请求/回复，一行一条，沿用 TraceRecord 的脱敏与单条 4MB 上限；
  - `logs.jsonl`：`SessionLogEntry`（session/tool/file/memory/error/question/answer/notice/llm），一行一条，`seq` 严格递增；
  - `attachments/`（消息附件）、`files/`（当前预留）、`screenshots/`（桌面截图）、`tmp/`（Bot 临时目录，经 `{{PARALLAX_TEMP_DIR}}` 传给规范）。
- 当前会话 id 只保存在主进程内存 Map（`storage/session-store.ts`）；会话 id 本身就是写入守卫：清空/换会话后，旧回合的晚到写入按文件里的 `sessionId` 判定并整次丢弃。
- 主进程是会话唯一写者：渲染层不再 `session:save`，只经 `session.current` 读快照、`session.logs/trace` 读只读数据；本地只保留乐观显示的用户消息、流式草稿、提问卡与输入历史。
- 渲染层 `chat.ts` 按实体 key 隔离消息、日志、状态与提问；`chat.state` 仍代理当前实体，消息列表通过自身的实体 key 读取各自状态。已加载实体的后台事件更新对应缓存，清空使对应视图代次失效；切换读取捕获目标 key，乱序响应不改变最新选择，读取期间有会话事件时重读，避免旧快照覆盖新消息。消息列表缓存与切换交互见 [主界面布局与交互](./ui.md)。
- 附件：`persistAttachments(entityKey, items)` 写当前会话 `attachments/`，消息只存相对路径；主进程 `resolveSessionAsset(entityKey, localPath)` 统一解析（缩略图、原始内容、打开文件都走它），附件相关 IPC 均带 entityKey。发送时渲染层先落盘、`chat.start` 随后把同一附件再写一次，写入统一用「临时文件 + rename」原子替换，避免缩略图/读原图请求读到被截断的半成品。
- 清空 = 旧目录原地保留 + 立即新建一个时间戳目录：先取消该实体在途请求、提问与排队，再写旧 `meta.json`、建新目录，最后推 `session.cleared`。`/clear` 与输入坞清空按钮同一条链路；空闲清空同样走这里，只是 `endReason: 'idle'`。
- 项目选择实际变化也走此清空链路，主 Agent、普通 Bot 与 CLI Bot 一致。CLI Bot 在新建会话目录前回收旧客户端，不再恢复历史 CLI 会话；切回旧项目和应用重启均从零开始，详见 [CLI 代理分工与结果返回](./bots.md#cli-代理分工与结果返回)。
- 每实体各自挂一个内存空闲计时（不落盘时间戳）：用户消息（`chat.start`、`user.answer`）后重新计时，满 1 小时且当前 `idle` 就新建会话；主 Agent 委托与定时任务等自动回合不计；忙碌或等待回答时不清空，改为每 5 分钟复查（`PARALLAX_SESSION_IDLE_MS` 可缩短，测试用）。应用重启后内存指针为空，不恢复旧会话；下一次交互（`ensureSession`）直接新建会话目录。
- 实体状态只有 `idle` / `running` / `waiting_user`，供联系人面板与当次会话展示；重启后状态回到 `idle`。
- Bot 回合收尾时，在 `idle` 状态事件之前通过 `session.message` 推送本轮已落盘的助手消息（包括工具步骤与失败结果），直聊和后台委托共用该链路；渲染层按消息 ID 合并，后台结果无需再次发送消息即可显示。推送前核对当前会话与本轮用户消息，清空后的旧回合不更新新视图。
- 请求形态恒为「system 前缀 + 按时间顺序追加的完整对话」：system 前缀固定顺序为 内置提示词 → 工具索引 → 自定义（用户版系统提示词）→ `/compact` 摘要 → Bot 清单 → 偏好块（全量）；按「变化频率 ÷ 体积」从低到高排列，由签名控制重建，段内保持稳定。`previewMessages` 返回当前消息快照，保证「查看上下文」与实际请求一致。**Bot 清单常驻前缀**（`buildBotCatalogBlock`，只含 id / 名称 / 标签 / 职责，不含工具与运行状态）；**Bot 状态不注入前缀**，需要时由 `read_bot_session` 按需读取。
- 应用事件用 **user 角色 + `internalEvent` 标记**（不是 system，否则必须提到前缀之后、打断历史缓存）：主 Agent 收到的是 Bot 委托完成、`notify_agent` 上报与定时任务等通知；Bot 结果只写 Bot 自己的会话，主 Agent 上下文只多一条应用通知。Bot 会话的模型请求由 Bot 自己的 system 规范 + 该会话历史组成，不出现 `@Bot` 前缀或主对话历史。
- Bot 提示词由「系统规范 + Bot 身份行 + 规范文件 + 当前项目块」组成（`BotManager.buildPrompt`）；当前项目块由 `buildProjectBlock` 构造，内容为项目名称、描述、地址与规范／记忆正文，与「查看上下文」共用；无选择时不注入，目录树内容不进入上下文。详见[项目模型](./projects.md)。
- Codex、Claude 直连绕过上述 Bot 模型请求，通过常驻连接由 CLI 独立维护上下文；Parallax 保存用户原文与 CLI 最终答复，正文增量直接进入对话草稿。停止优先中断当前轮而保留进程，清空后晚到增量仍受会话守卫限制；具体连接、目录与上下文边界见 [CLI 代理分工与结果返回](./bots.md#cli-代理分工与结果返回)。
- Bot 唤醒：`delegate_to_bot({ botId, task, context?, wakeAgent? })` 立即返回 `{ botId, botName, delegationId, status, wakeAgent }`；用户回合 `wakeAgent` 默认 true，自动回合默认 false。成功、失败和取消（含排队取消）都保存结果通知，再按策略唤醒。`notify_agent({ message, wakeAgent? })` 默认只保存进度，显式 true 才请求唤醒。`channel.ts` 合并短时间内的通知，主 Agent 空闲时用 `resumeInternal` 消费已有上下文，不重复追加输入；忙碌/等待回答时排队，停止/取消提问/清空使待唤醒与旧委托的唤醒资格失效。旧会话结果不进入新会话。后台答复经 `session.message` 推送，输入坞按实体状态显示停止按钮。`npm run test:wake` 验证此链路和消息兼容。
- 定时任务：`schedule_wake` 写 `~/.parallax/schedule/schedule.json`，`scheduler.ts` 到点回调 `target`——`bot` 直接调 `BotManager.send` 起一个 Bot 会话回合，`agent` / `user` 走内部事件回合（`target: 'user'` 只允许直接转达，不给工具）；到点后 Agent 的答复作为普通助手消息落盘显示；先落盘 `firedAt` 再执行（宁可漏一次不重复），应用没运行时不触发，下次启动按 `missedPolicy` 补发或跳过，电源恢复时重新对齐。
- 记忆注入不做按轮检索：偏好全量注入；长期资料（reference）不注入，由 Agent 调用 `list_memories` 主动查。记忆库 `~/.parallax/memory/memory.sqlite`（`node:sqlite` 动态 import，失败降级不影响对话）；近重复合并、`supersedes` 标记取代。
- 记忆只有两类：`preference`（偏好，仅当用户明确要求记住时才写）、`reference`（密码/账户/路径/项目结构等长期资料，允许明文）。旧分类 `activity` / `constraint` / `fact` / `decision` 在打开记忆库时清除，不做迁移。工具、用户与主 Agent 写入走同一实现；没有归档抽取，记忆使用规则直接写在 `AGENT_SYSTEM_PROMPT`。

## 数据

主 Agent 也可独立选择项目：system 前缀在偏好块之后追加当前项目资料及规范／记忆，与「查看上下文」共用构造与签名更新逻辑。项目选择不写入会话，清空会话保留选择，重启恢复无项目；主 Agent 与 Bot 互不继承项目。详见[项目模型](./projects.md)。

工具实时过程复用 `logs.jsonl` 与 `session.log`，不新增独立文件或 IPC 通道；运行中可用日志中的过程快照恢复展示，结束后读取原消息的 `ToolEvent.progress`。过程只作展示，不参与历史到模型上下文的转换。详见[Bot 工具执行过程](./bots.md#工具执行过程)。

会话详情弹窗对主 Agent 和普通 Bot 提供「上下文 / 轨迹 / 日志」三个页签；Codex、Claude 直连只提供「上下文 / 日志」，隐藏轨迹，均默认打开上下文。复制、刷新与展示预算共用同一实现。上下文按实体读取：Agent 使用 `previewMessages`，普通 Bot 执行中读取本轮实际消息与白名单工具，空闲时使用与执行共用的提示词构造方法，从当前会话原文重建；CLI 可见范围见 [Bot 文档](./bots.md#cli-代理分工与结果返回)。查看不会创建 Bot 会话；尚未创建会话时，规范里的 `{{PARALLAX_TEMP_DIR}}` 保留占位符，首次执行才替换为实际目录。清空后不再展示旧会话的执行中上下文。

所有用户数据在 `~/.parallax/`（路径常量见 `src/main/storage/paths.ts`）：`sessions/` 是唯一会话根，内含 `agent/`、`bot-<id>/` 各时间戳会话目录（每条会话含原文、`requests.jsonl`、`logs.jsonl`、附件、截图与临时目录）；`bots/<id>/` 同时容纳用户 Bot 定义与持久数据（`bot.json`、`tools.js` / `tools.mjs`、`rules.md`、`avatar.svg`、`rules.custom.md`、`data/`）；其余包括 `memory/`、`browser/`、`setting/`、`todo/`、`undo/`、`schedule/`、`artifacts/`、`token-usage/` 等目录。`log/` 只放应用运行日志（`parallax.log` / `renderer.log`）。

旧数据不写迁移代码：旧 `conversation/`、`bot-conversation/`、`bot-data/`、`bot-rules/` 与旧的用户 Bot 定义不再读取，可手动删除（`paths.ts` 里仍保留旧目录常量与辅助函数，但业务已不再读写）。`log/` 仍是当前应用日志目录，不要删。

自动化测试经 `PARALLAX_TEST_HOME` 环境变量覆盖数据根，全部落在 `testing/report/run-*/home/` 隔离目录，不碰真实用户数据。
