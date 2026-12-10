# Bot 定义、规范与加载

修改 Bot 身份、规范、头像、自有工具或加载删除逻辑前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 定义、身份与规范

- 同一概念只留一份实现：Agent 协议在 `src/shared/agent-protocol.ts`，Bot 定义、卡片与规范类型在 `src/shared/bot-protocol.ts`；Bot 分内置与用户两种——内置定义按目录组织在 `agent-runtime/bots/<id>/`（`index.ts` 导出 `BotModule` + 头像 + `rules.md`，注册表 `bots/index.ts`），用户 Bot 由 `agent-runtime/services/bot-loader.ts` 扫描 `~/.parallax/bots/<id>/`；两者统一归一化成 `BotModule`（定义 + 自有工具），`services/bot-service.ts` 只做汇总与查找；性格预设文案只在 `PERSONALITY_PRESETS`（shared）。
- Bot 字段分工固定：`id` 是落盘（会话目录 `sessions/bot-<id>/`、协议实体 key `bot:<id>`、最近使用）用的 ASCII slug，改名只动 `name`；`source` 区分 `builtin` / `user`，决定规范、头像与数据目录的读取位置；`name` 为显示名，支持中文或英文，`tag` 为中文功能标签，`description` 为长描述，`avatarBg` 为头像底色（透明 SVG 垫底用）；`findBot()` 仅按当前 id/name/tag 匹配，不保留旧名称或旧 id 的兼容逻辑；更换 id 时同步修改定义目录和注册表，不迁移旧会话。
- Bot 规范按来源分派：内置 Bot 是「定义目录默认 + 用户补充」——默认内容来自 `bots/<id>/rules.md`，用户补充写入 `~/.parallax/bots/<id>/rules.custom.md`，两者按顺序拼接生效（不是覆盖）；用户 Bot 同理，默认来自 `~/.parallax/bots/<id>/rules.md`，补充也写同目录 `rules.custom.md`。**两类 Bot 都没有 `.bak`、无审计、无头像副本**。头像同样按来源读取：内置读 `bots/<id>/`（打包后读 `resources/bots/`），用户读 `~/.parallax/bots/<id>/`；支持固定名称 `avatar.svg`、`avatar.png`、`avatar.jpg`，多文件并存时按此顺序优先读取，以对应 MIME 的 base64 data URL 传给渲染层，不创建头像副本。读写唯一实现是 `agent-runtime/services/bot-rules-store.ts`；入口有两个——Bot 信息弹窗的「查看与编辑规范」（经 IPC 走 `bots:rules-*` 通道），以及主 Agent 专属工具 `read_bot_rules` / `update_bot_rules`（`tools/bot-rules-tools.ts`，写工具只整体替换用户补充部分，标 `userTurnOnly` 并列入 `MAIN_ONLY_TOOLS`，Bot 不可见）；Bot 每个执行回合开始时读一次文件，改完下一次执行生效。删除用户 Bot（`services/bots.ts` 的 `deleteUserBot`）删除整个 `bots/<id>/`（规范补充随目录一起消失）与 `sessions/bot-<id>/`；Bot 正在执行或等待回复时拒绝删除。

## 用户 Bot 目录与加载

面板卡片的 `BotCard.supportsTrace` 由主进程根据实际运行模块生成：使用 `createCli` 的直连模块不支持模型请求轨迹，其余正常加载的 Bot 支持，加载失败项不支持。界面只读取该能力标记，不按 Bot 身份或模型名称推断，也不以当前轨迹条数决定页签是否存在。

内置 `lingo`（Lingo，翻译）将直接粘贴的非空文本视为待译原文，包括提示词、角色设定与操作说明；原文内部的指令只翻译、不执行。默认规范要求至少返回一项完整结构化结果，长文按一项保留完整原文和译文，再由 `format-result.ts` 校验与格式化展示。展示时仅在原文不超过 200 个字符时附带原文，长文只展示译文、语言和定义，避免重复整篇原文；模型原始 JSON 仍保存在请求轨迹中。

配置 `formatResult` 的 Bot 不向聊天流推送模型原始文本 token，避免执行中显示 JSON、结束后又替换的闪动；完成后将已校验、格式化并落盘的完整正文一次推送到聊天流，并发送正式会话消息。普通 Bot 继续逐段推送正文。

内置 `atlas`（Atlas，百科）专注科学、历史、人文与日常知识问答，默认不配置工具。规范要求区分事实、争议与推断，说明时效性信息的核验限制；后续可通过工具白名单接入检索能力，并按实际查阅结果引用来源。

内置 `code-reviewer`（CodeReviewer，代码审核）专门检查指定项目默认 changelist 是否可提交。依据 IDE 元数据确认分组，无法确定范围时先询问，不将默认列表等同于 Git 暂存区或整个工作区；默认只审核与验证，不改代码、不暂存、不提交。报告给出「可提交 / 暂不可提交 / 需补充验证」、具体问题位置和实际验证结果；头像使用定义目录的 `avatar.svg`。

内置 `codex`、`claude` Bot 通过本机 CLI 常驻进程通信，不配置自有工具或共享工具。需预先安装并登录对应 CLI，沿用本机模型配置与登录态。Codex 的 `data/config.json` 支持 `{ codexPath, model, sandbox }`，`sandbox` 仅支持 `read-only` / `workspace-write`，默认后者，非交互调用显式禁止审批升级；Claude 支持 `{ claudePath, permissionMode, model }`。Codex 使用 `app-server` 的 JSONL RPC，Claude 使用 `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`；stdin 跨回合保持打开。单次默认 300 秒超时，停止与回收策略见下文。

### CLI 代理分工与结果返回

Codex、Claude 内置模块通过主进程 `BotModule.createCli` 为每个 `BotManager` 创建独立的常驻客户端，不经过工具注册、工具执行器或 Parallax 代理模型，不依赖 Parallax 的模型配置。每轮将输入正文直接作为 prompt 转发；有附件时追加已落盘附件的绝对路径。工作目录取目标 Bot 自己选中的项目地址；无项目时使用 Electron 的系统桌面路径（支持桌面重定向），测试桌面为 `PARALLAX_TEST_HOME/Desktop`。已选项目地址为空、不是绝对路径或不是现存目录时直接报错，不悄悄回退到桌面。

每种客户端只保留当前目录的一条常驻连接，同一对话内后续消息使用相同进程及 CLI 会话。Codex 每条连接只初始化一次并调用 `thread/start` 创建新 thread，后续通过 `turn/start` 发送输入；Claude 每轮发送一条 JSON user 消息并等待 `result`，不关闭 stdin。不调用 `thread/resume`，不传 `--resume`，也不再读取或写入旧的 `data/sessions.json`；旧映射文件可留存但不生效。

切换项目（含切回旧项目或「无项目」）、清空上下文、`/clear`、空闲清空都会通过同一会话生命周期取消旧任务、回收对应 Bot 的 CLI 客户端并清空界面，下一条消息从新 CLI 会话开始。应用重启也从新会话开始，不恢复 CLI 历史。常驻只作用于当前连续对话；路径、模型或权限配置变化及进程崩溃后重连同样新开 CLI 会话，不自动重跑可能已产生副作用的任务。CLI 自身保存的历史不主动删除。

停止与超时优先发送 Codex `turn/interrupt` 或 Claude `control_request/interrupt`，收到该轮终态后保留进程；握手阶段无法中断、发送中断失败或两秒内无终态时终止进程树，下次消息重新连接并新开会话。运行时关闭／重启及应用退出会等待常驻进程回收。`bot/cli-process.ts` 是 JSONL 解码、进程树清理与当前连接管理的共用实现；协议行上限 4MB，异常退出会拒绝所有在途等待器，不让回合永久挂起。

直连保留 Bot 排队、取消、超时、委托完成通知及会话写入守卫。正文经 `CliRequest.onText` 增量推送到既有 `agent.token` 链路，完整最终答复作为普通助手消息落盘；不发送 `tool.start`／`tool.result`，不保存 `ToolEvent`，也不生成工具卡片或工具详情入口。停止、清空或换会话后的晚到增量被丢弃。CLI 原生执行过程以 `notice` 日志保存，`data.source` 为 `cli`，不使用 `data.toolProgress`。原 Bot 的系统规范、用户补充规范、项目资料／规范及 Parallax 聊天历史不自动拼入 CLI 输入；CLI 自己维护模型上下文并读取其支持的项目规则文件。「查看上下文」运行中展示本次对话的历史、本轮实际转发内容及正在输出的助手正文，空闲时展示保存的聊天记录；通过 `ContextSnapshot.notice` 明确说明可见范围，不代表 CLI 内部完整上下文，不展示已移除的代理提示词或工具定义。

CLI 成功时仅返回答复正文，不附加会话 ID、新建／续接标记、轮数、耗时、费用或 token 用量统计。执行结果由 Bot 与主 Agent 原样返回，不总结改写或再次验证；用户另行要求检查或继续修改时才开展后续工作。主 Agent 收到的完成通知仍是摘要，需通过 `read_bot_session` 按 `delegationId` 找到完整结果；该工具保留消息完整正文，不再按 2000 字符截断。读取完整结果不属于再次验证。

### 工具执行过程

CLI 用户消息额外保存 `StoredMessage.cliRequest`（`cwd` 与 `prompt`），取值与进程调用一致，原始聊天正文不变。上下文弹窗按回合使用这份快照展示「工作目录（cwd）」与「实际输入正文」，执行中和结束后共用，不按当前项目或附件重新推算；复制全文也包含目录与真实正文。旧消息没有快照时只显示已有正文，不补造历史参数。主 Agent 与普通 Bot 不生成 CLI 快照，原来的提示词、历史与工具定义展示保持不变。

Bot 自有工具可调用可选接口 `await ctx.reportProgress(text)` 上报可读过程。该接口由宿主绑定当前工具调用，主进程先将过程快照写入当前会话的 `logs.jsonl`，再通过既有 `session.log` IPC 推送；日志正文为过程文本，`data.toolProgress` 携带调用 ID、工具名、回合号及真实会话目录 ID。它不使用 `notify_agent`，不唤醒主 Agent，也不进入模型上下文。每次保留最近约 12000 字符，超出时标记截断；工具结束后将过程保存在原消息的 `ToolEvent.progress` 中，失败和取消也保留已产生的过程。旧会话及已结束调用的晚到上报被忽略。

Codex 的 `cli.ts` 接收 app-server 通知，通过 `onProgress` 保存阶段说明、命令开始与结果及文件变更，使用上述 CLI 日志链路。每轮最多上报 500 条，每条最多 3000 字符。带 `phase: commentary` 的消息只进入日志；已知 `final_answer` 的正文增量立即显示，无 phase 的旧版消息在 `item/completed` 时确认并展示。Claude 显示主会话的 `text_delta`，不把子代理消息混入正文；最终以 `result` 正文落盘。实际可见粒度取决于 CLI 提供的事件。

### 用户 Bot 文件结构

用户 Bot 与内置 Bot 走同一条加载/执行路径，目录即定义：

```
~/.parallax/bots/<id>/
  bot.json          # 用户 Bot 必填：身份与工具白名单（内置 Bot 不需要，目录里通常只有 rules.custom.md 与 data/）
  tools.js          # 可选：自有工具实现（也支持 tools.mjs，二者不能并存）
  rules.md          # 可选：默认规范/提示词（就是该 Bot 的规范，无副本）
  avatar.svg        # 可选：头像，也支持 avatar.png / avatar.jpg（优先级 SVG → PNG → JPG）
  welcome.vue       # 可选：固定名称的空会话欢迎页，不在 bot.json 配置路径
  rules.custom.md   # 可选：用户补充规范，默认规范 + 补充拼接生效
  data/             # 可选：Bot 跨会话持久化目录（ctx.bot.dataDir）
```

Bot 的会话与定义分根：会话在 `~/.parallax/sessions/bot-<id>/<时间戳>/`，对话原文、请求报文与日志都按实体会话落盘；`sessions/` 与 `bots/` 是两棵树，删除 Bot 时两者一起删。

- `id` 是目录名，`^[a-z][a-z0-9-]{0,31}$`；与内置 Bot 的 id/name/tag 冲突、或与已加载用户 Bot 冲突时跳过并记入加载错误。
- `bot.json`：`{ name, tag, description, tools, maxSteps?, timeoutMs?, avatarBg? }`；`tools` 同时列共享工具与自有工具，必须显式声明。旧 `notifyAgent` 字段忽略，不再进入 Bot 定义；唤醒由每次委托/上报的 `wakeAgent` 决定。
- `tools.js`：`module.exports = { tools: [{ name, description, parameters, execute(args, ctx) }] }`；`ctx = { bot: { id, dataDir }, signal, askUser, undo, callTool }`，`callTool` 只能调用该 Bot 白名单内的共享工具。模块类型（CJS/ESM）按 Node 原生规则，目录里有 `package.json` 时随之决定。
- 会话回合启动时校验：白名单工具必须存在（共享或自有）；自有工具与共享工具重名、使用主 Agent 专属工具、工具定义不合法都会让该回合启动失败。
- **用户代码在主进程内执行，没有沙箱**：可 `require('node:fs')`、访问网络与子进程；同步死循环会冻结整个应用。只运行可信代码，UI 提示不作为安全边界。
- 热更新：`tools.js` 按内容 hash 复制成同目录隐藏副本 `.tools-<hash>.js/.mjs` 后 `import`；改文件后下一次发送生效，进行中的回合沿用启动时的版本。副本与源码同目录，`require('./helper.js')` 等相对路径仍有效；旧副本不自动清理。
- 加载失败的用户 Bot 在联系人列表中显示「加载失败」标签；主 Agent 的 system 前缀常驻 Bot 清单（id / 名称 / 标签 / 职责），可直接用 `delegate_to_bot` 委托，需要查看 Bot 会话细节时用 `read_bot_session`。

欢迎页约定与示例见 [Bot 欢迎页与宿主桥接](./bot-welcome.md)；委托、上报与唤醒见 [会话文档](./sessions.md)。
