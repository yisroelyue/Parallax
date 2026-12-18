# Bot 定义、规范与加载

修改 Bot 身份、规范、头像、自有工具或加载删除逻辑前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 定义、身份与规范

Draft 通过提示词区分规格设计稿与 HTML 真实 App 场景模拟：前者可带尺寸和说明，后者以真实界面、状态与必要交互为主，不强制添加评审标注；仅由自然语言指定，不增加代码模式入口。

普通内置 Bot 与用户 Bot 统一使用 `bot/system-prompt.ts` 中的共用系统规范，包含工具执行前简短说明意图、只在新方向或尚未说明时补充、不逐次重复解释的沟通要求；与主 Agent 共用的系统信息块及执行原则见[运行时文档](./runtime.md#工具执行过程)。CLI 直连 Bot 的提示词仍由各自 CLI 管理，见下文的 CLI 代理分工。

### 任务类型与 Agent 可见性

- `BotDefinition`、`BotCard` 与用户 `bot.json` 均包含必填 `interactionType: 'stateless' | 'task' | 'conversation'` 和 `agentVisible: boolean`，由 shared Bot 协议统一定义，加载时校验，旧用户定义的 taskType 为 one-shot 或 persistent 时分别映射到 stateless 或 task。
- `agentVisible` 控制主 Agent 的 Bot 清单注入，不作为权限系统；用户界面仍展示并允许使用不可见 Bot。清单同时展示任务类型，配置变化由前缀签名生效。
- 内置 Lingo 为一次性且对主 Agent 不可见，News 与「你问我猜」为会话型且可见，其余内置 Bot 为任务型且可见；失败条目投影为不可见。
- Task 生命周期、目录、调用与结果通知以 [会话文档](./sessions.md#task-与一次性执行) 为准。

- 同一概念只留一份实现：Agent 协议在 `src/shared/agent-protocol.ts`，Bot 定义、卡片与规范类型在 `src/shared/bot-protocol.ts`；Bot 分内置与用户两种——内置定义按目录组织在 `agent-runtime/bots/<id>/`（`index.ts` 导出 `BotModule` + 头像 + `rules.md`，注册表 `bots/index.ts`），用户 Bot 由 `agent-runtime/services/bot-loader.ts` 扫描 `~/.parallax/bots/<id>/`；两者统一归一化成 `BotModule`（定义 + 自有工具），`services/bot-service.ts` 只做汇总与查找；性格预设文案只在 `PERSONALITY_PRESETS`（shared）。
- Bot 字段分工固定：`id` 是落盘（任务归属、通信参与者 `bot:<id>`、最近使用）用的 ASCII slug，改名只动 `name`；`source` 区分 `builtin` / `user`，决定规范、头像与数据目录的读取位置；`name` 为显示名，支持中文或英文，`tag` 为中文功能标签，`description` 为长描述，`avatarBg` 为头像底色（透明 SVG 垫底用）；`findBot()` 仅按当前 id/name/tag 匹配，不保留旧名称或旧 id 的兼容逻辑；更换 id 时同步修改定义目录和注册表，不迁移旧会话。
- Bot 规范按来源分派：内置 Bot 是「定义目录默认 + 用户补充」——默认内容来自 `bots/<id>/rules.md`，用户补充写入 `~/.parallax/bots/<id>/rules.custom.md`，两者按顺序拼接生效（不是覆盖）；用户 Bot 同理，默认来自 `~/.parallax/bots/<id>/rules.md`，补充也写同目录 `rules.custom.md`。**两类 Bot 都没有 `.bak`、无审计、无头像副本**。头像同样按来源读取：内置读 `bots/<id>/`（打包后读 `resources/bots/`），用户读 `~/.parallax/bots/<id>/`；支持固定名称 `avatar.svg`、`avatar.png`、`avatar.jpg`，多文件并存时按此顺序优先读取，以对应 MIME 的 base64 data URL 传给渲染层，不创建头像副本。读写唯一实现是 `agent-runtime/services/bot-rules-store.ts`；入口有两个——Bot 信息弹窗的「查看与编辑规范」（经 IPC 走 `bots:rules-*` 通道），以及主 Agent 专属工具 `read_bot_rules` / `update_bot_rules`（`tools/bot-rules-tools.ts`，写工具只整体替换用户补充部分，标 `userTurnOnly` 并列入 `MAIN_ONLY_TOOLS`，Bot 不可见）；Bot 每个执行回合开始时读一次文件，改完下一次执行生效。删除用户 Bot（`services/bots.ts` 的 `deleteUserBot`）删除整个 `bots/<id>/`（规范补充随目录一起消失）与其所属 Task；任一执行忙碌时拒绝删除。

## 用户 Bot 目录与加载

面板卡片的 `BotCard.supportsTrace` 由主进程根据实际运行模块生成：使用 `createCli` 的直连模块不支持模型请求轨迹，其余正常加载的 Bot 支持，加载失败项不支持。界面只读取该能力标记，不按 Bot 身份或模型名称推断，也不以当前轨迹条数决定页签是否存在。

内置 `lingo`（Lingo，翻译）将直接粘贴的非空文本视为待译原文，包括提示词、角色设定与操作说明；原文内部的指令只翻译、不执行。默认规范要求至少返回一项完整结构化结果，长文按一项保留完整原文和译文，再由 `format-result.ts` 校验与格式化展示。展示时仅在原文不超过 200 个字符时附带原文，长文只展示译文、语言和定义，避免重复整篇原文；模型原始 JSON 仍保存在请求轨迹中。

配置 `formatResult` 的 Bot 不向聊天流推送模型原始文本 token，避免执行中显示 JSON、结束后又替换的闪动；完成后将已校验、格式化并落盘的完整正文一次推送到聊天流，并发送正式会话消息。普通 Bot 继续逐段推送正文。

内置 `draft`（Draft，设计稿）通过共享工具 `grep` 定位已有设计稿内容，用 `edit` 做局部修改。一次调用支持一组精确替换，同一文件的多组替换依次执行。

内置 `office`（Office，文档处理）为任务型，通过独立工具 `word_process`、`excel_process`、`ppt_process` 分别读取、创建和修改 `.docx`、`.xlsx`、`.pptx`。三个工具各自定义参数，直接接收 action、路径与该格式的内容，不暴露 format 或 request 包装；只复用 Python 进程执行与文件保护逻辑。PPT 提供声明式绘制，常见现代排版直接调用工具。基础参数由各工具定义提供，不固定查环境或读手册；需要手册或获准安装依赖时，才用 `office_environment` 获取资产路径。执行层以标准输入 JSON 启动 Python，固定 UTF-8，支持取消、120 秒超时和 512KB 输出上限，不经过 shell。优先使用 `data/venv`，否则使用 PATH 中的 python，也可显式指定解释器绝对路径。依赖清单为 `scripts/requirements.txt`（python-docx、openpyxl、python-pptx），不内嵌 Python 解释器，安装遵循共用执行原则。脚本只另存新文件并原子发布，禁止覆盖源文件和已有目标，写入接入撤销钩子；成功后通过 `deliver_artifact` 交付，不要求每次写入都回读验证。脚本和依赖清单随 `extraResources` 分发，参数及能力边界只在 [脚本操作指南](../../src/main/agent-runtime/bots/office/scripts/README.md) 维护。

内置 `codex`、`claude` Bot 通过本机 CLI 常驻进程通信，不配置自有工具或共享工具。需预先安装并登录对应 CLI，沿用本机模型配置与登录态。Codex 的 `data/config.json` 支持 `{ codexPath, model, sandbox }`，`sandbox` 仅支持 `read-only` / `workspace-write`，默认后者，非交互调用显式禁止审批升级；Claude 支持 `{ claudePath, permissionMode, model }`。Codex 使用 `app-server` 的 JSONL RPC，Claude 使用 `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`；stdin 跨回合保持打开。单次默认 300 秒超时，停止与回收策略见下文。

### CLI 代理分工与结果返回

Codex、Claude 内置模块通过主进程 `BotModule.createCli` 为每个 `BotManager` 创建独立的常驻客户端，不经过工具注册、工具执行器或 Parallax 代理模型，不依赖 Parallax 的模型配置。每轮将输入正文直接作为 prompt 转发；有附件时追加已落盘附件的绝对路径。工作目录固定使用 Electron 的系统桌面路径（支持桌面重定向），测试桌面为 `PARALLAX_TEST_HOME/Desktop`。

每个 Task 各自持有一条常驻连接，同一任务内后续消息使用相同进程及 CLI 会话。Codex 每条连接只初始化一次并调用 `thread/start` 创建新 thread，后续通过 `turn/start` 发送输入；Claude 每轮发送一条 JSON user 消息并等待 `result`，不关闭 stdin。不调用 `thread/resume`，不传 `--resume`，也不再读取或写入旧的 `data/sessions.json`；旧映射文件可留存但不生效。

手动清空与 `/clear` 通过同一生命周期取消执行、回收连接并清空对应上下文。Task 不因空闲清空，应用重启会重读持久任务。CLI 原生会话不 resume：连接重建时把该 Task 已保存的对话原文前置到本轮真实 prompt，使用户可继续工作；同一连接内后续只转发新输入。快照记录包含历史前置内容的真实 prompt。不自动重跑中断回合，CLI 自身保存的历史不主动删除。

停止与超时优先发送 Codex `turn/interrupt` 或 Claude `control_request/interrupt`，收到该轮终态后保留进程；握手阶段无法中断、发送中断失败或两秒内无终态时终止进程树，下次消息重新连接并新开会话。运行时关闭／重启及应用退出会等待常驻进程回收。`bot/cli-process.ts` 是 JSONL 解码、进程树清理与当前连接管理的共用实现；协议行上限 4MB，异常退出会拒绝所有在途等待器，不让回合永久挂起。

直连保留 Bot 排队、取消、超时、委托完成通知及会话写入守卫。正文经 `CliRequest.onText` 增量推送到既有 `agent.token` 链路，完整最终答复作为普通助手消息落盘；不发送 `tool.start`／`tool.result`，不保存 `ToolEvent`，也不生成工具卡片或工具详情入口。停止、清空或换会话后的晚到增量被丢弃。CLI 原生执行过程以 `notice` 日志保存，`data.source` 为 `cli`，不使用 `data.toolProgress`。Bot 系统规范与用户补充规范不自动拼入 CLI 输入；Task 历史仅在新连接首轮按上节重放；CLI 自己维护模型上下文并读取其支持的项目规则文件。「查看上下文」运行中展示本次对话的历史、本轮实际转发内容及正在输出的助手正文，空闲时展示保存的聊天记录；通过 `ContextSnapshot.notice` 明确说明可见范围，不代表 CLI 内部完整上下文，不展示已移除的代理提示词或工具定义。

CLI 成功时仅返回答复正文，不附加会话 ID、新建／续接标记、轮数、耗时、费用或 token 用量统计。执行结果由 Bot 与主 Agent 原样返回，不总结改写或再次验证；用户另行要求检查或继续修改时才开展后续工作。持续任务的完成通知携带 `taskId`，用 `read_task` 按任务读取完整正文。读取完整结果不属于再次验证。

### 工具执行过程

CLI 用户消息额外保存 `StoredMessage.cliRequest`（`cwd` 与 `prompt`），取值与进程调用一致，原始聊天正文不变。上下文弹窗按回合使用这份快照展示「工作目录（cwd）」与「实际输入正文」，执行中和结束后共用，不按当前附件重新推算；复制全文也包含目录与真实正文。旧消息没有快照时只显示已有正文，不补造历史参数。主 Agent 与普通 Bot 不生成 CLI 快照，原来的提示词、历史与工具定义展示保持不变。

Bot 自有工具可调用可选接口 `await ctx.reportProgress(text)` 上报可读过程。该接口由宿主绑定当前工具调用，主进程先将过程快照写入当前会话的 `logs.jsonl`，再通过既有 `session.log` IPC 推送；日志正文为过程文本，`data.toolProgress` 携带调用 ID、工具名、回合号及真实会话目录 ID。它不使用 `notify_agent`，不唤醒主 Agent，也不进入模型上下文。每次保留最近约 12000 字符，超出时标记截断；工具结束后将过程保存在原消息的 `ToolEvent.progress` 中，失败和取消也保留已产生的过程。旧会话及已结束调用的晚到上报被忽略。

Codex 的 `cli.ts` 接收 app-server 通知，通过 `onProgress` 保存阶段说明、命令开始与结果及文件变更，使用上述 CLI 日志链路。每轮最多上报 500 条，每条最多 3000 字符。带 `phase: commentary` 的消息只进入日志；已知 `final_answer` 的正文增量立即显示，无 phase 的旧版消息在 `item/completed` 时确认并展示。Claude 显示主会话的 `text_delta`，不把子代理消息混入正文；最终以 `result` 正文落盘。实际可见粒度取决于 CLI 提供的事件。

### 用户 Bot 文件结构

`tools` 支持工具组名：例如 `tools: ['browser']` 整组分配浏览器工具，也可与单个工具名混用。执行前统一展开去重，白名单校验、上下文预览与自有工具 `callTool` 共用展开后的成员；现有 Bot 不自动获得工具组。

用户 Bot 与内置 Bot 走同一条加载/执行路径，目录即定义：

```
~/.parallax/bots/<id>/
  bot.json          # 用户 Bot 必填：身份与工具白名单（内置 Bot 不需要，目录里通常只有 rules.custom.md 与 data/）
  tools.js          # 可选：自有工具实现（也支持 tools.mjs，二者不能并存）
  background.js     # 可选：后台生命周期入口（也支持 background.mjs，二者不能并存）
  rules.md          # 可选：默认规范/提示词（就是该 Bot 的规范，无副本）
  avatar.svg        # 可选：头像，也支持 avatar.png / avatar.jpg（优先级 SVG → PNG → JPG）
  welcome.vue       # 可选：固定名称的空会话欢迎页，不在 bot.json 配置路径
  rules.custom.md   # 可选：用户补充规范，默认规范 + 补充拼接生效
  data/             # 可选：Bot 跨会话持久化目录（ctx.bot.dataDir）
```

Bot 定义与任务数据分根，具体布局及删除顺序见 [会话文档](./sessions.md#task-与一次性执行)。

- `id` 是目录名，`^[a-z][a-z0-9-]{0,31}$`；与内置 Bot 的 id/name/tag 冲突、或与已加载用户 Bot 冲突时跳过并记入加载错误。
- `bot.json`：`{ name, tag, description, interactionType, agentVisible, tools, maxSteps?, timeoutMs?, avatarBg? }`；`tools` 同时列共享工具与自有工具，必须显式声明。`wakeAgent` 只控制持续任务每次委托／上报的唤醒策略。
- `tools.js`：`module.exports = { tools: [{ name, description, parameters, execute(args, ctx) }] }`；`ctx = { bot: { id, dataDir }, signal, askUser, undo, callTool }`，`callTool` 只能调用该 Bot 白名单内的共享工具。模块类型（CJS/ESM）按 Node 原生规则，目录里有 `package.json` 时随之决定。
- 会话回合启动时校验：白名单工具必须存在（共享或自有）；自有工具与共享工具重名、使用主 Agent 专属工具、工具定义不合法都会让该回合启动失败。
- **用户代码在主进程内执行，没有沙箱**：可 `require('node:fs')`、访问网络与子进程；同步死循环会冻结整个应用。只运行可信代码，UI 提示不作为安全边界。
- 热更新：`tools.js` 按内容 hash 复制成同目录隐藏副本 `.tools-<hash>.js/.mjs` 后 `import`；改文件后下一次发送生效，进行中的回合沿用启动时的版本。副本与源码同目录，`require('./helper.js')` 等相对路径仍有效；旧副本不自动清理。
- 加载失败的用户 Bot 在联系人列表中显示「加载失败」标签；主 Agent 的 system 前缀只常驻可见 Bot 清单。仅按本轮用户明确点名的目标委托由系统提示词与工具描述约束；代码不校验用户点名、Bot 可见性或回合来源，自动回合同样开放委托工具。持续任务的查找与读取见会话文档。

欢迎页约定与示例见 [Bot 欢迎页与宿主桥接](./bot-welcome.md)；委托、上报与唤醒见 [会话文档](./sessions.md)。

## 你问我猜

内置 `name-game`（你问我猜）为会话型 Bot，不提供专属欢迎页、表单或游戏 IPC。通过 `@你问我猜` 续接该 Bot 的固定对话，不创建 Task。用户通过普通聊天约定谁出题、谁提问和猜姓名，不限制次数；同一对话可交换角色、揭晓或再来一局。Bot 出题时先调用唯一自有工具 `set_answer({ answer })`，后续以最近一次成功调用的参数为谜底，同一局不重复设定；用户出题时不调用。答案仅随宿主工具记录保存在聊天原文与请求轨迹中，不创建额外游戏状态文件或读取工具。

`set_answer` 沿用普通工具的事件、参数、结果与聊天展示。跨轮续聊与重启恢复遵循[会话上下文规则](./sessions.md)，工具详情可查看谜底。

## 后台脚本与热重载

- 普通任务型与会话型 Bot 可以提供固定文件 `background.js` / `background.mjs`，导出 `setup(ctx)`，返回可选 `{ dispose() }`。不在 `bot.json` 配置脚本路径；内置模块也可直接提供 `BotModule.setup`，磁盘脚本优先。一次性与 CLI Bot 不支持后台入口。
- 后台协议唯一来源为 `agent-runtime/bot/types.ts` 的 `BotBackgroundContext`、`BotBackgroundSetup`，属于主进程代码契约，不增加聊天消息类型。后台脚本在主进程执行，与用户自有工具一样没有沙箱，不应在模块顶层创建副作用。
- 宿主在 Task 恢复完成后扫描并为每个 Bot 启动一个后台实例，通过目录文件监听和 100 毫秒防抖检测新增、删除、定义与脚本变化；忽略 data、规范和哈希副本等无关变动，不再每秒全量读盘。刷新串行执行并合并待处理请求，避免积压。修改入口文件后，先中止旧实例、停止轮询、调用 `dispose()` 并等待宿主托管的在途工作，再加载新版本；不需要重启应用。语法或 setup 错误写应用运行日志，不重复启动同一失败版本，不影响其他 Bot。相对依赖仍按 Node 缓存处理，仅入口文件内容参与热重载。
- 内置 Bot 的默认 `background.js` 随资产打包，首次启动复制到 `PARALLAX_PATHS.botsDir/<id>/background.js`，之后修改这份用户文件；后续启动不覆盖。升级默认脚本不会自动替换已有用户脚本，需要手动同步以启用新的业务调度方式。删除该文件会重新使用默认脚本；需要停用业务时修改业务配置。哈希副本 `.background-<hash>.js/.mjs` 与入口同目录，用于绕过模块缓存。
- `ctx.bot` 提供 `id / dataDir`；`ctx.signal` 在重载、删除和退出时中止；`ctx.listTasks()` 从主进程内存索引列出当前 Bot 的持久任务；`ctx.log(text)` 写应用运行日志。
- `await ctx.send({ taskId, message, signal? })` 绑定当前 Bot，任务型继续已有 Task，会话型必须省略 taskId 并续接该 Bot 的对话，返回该轮最终 `{ status, content }`。不自动创建 Task，不允许唤醒其他 Bot 的 Task，不唤醒主 Agent。沿用原有 Task 串行与全局并发队列。旧实例及可选 signal 的取消只撤销本次唤醒，不影响同 Task 的其他用户消息。
- `ctx.setInterval(async () => { ... }, milliseconds)` 是宿主管理的轮询，返回停止函数；同一回调不重入，异常由宿主捕获。复杂任务不要在 setup 中等待长时间业务完成。自建的定时器、监听器、子进程必须在 `dispose()` 清理，异步工作遵守中止信号；使用托管接口才能让宿主等待在途工作。同步死循环仍会阻塞主进程。
- `ctx.setTimeout(callback, milliseconds)` 注册宿主管理的一次性定时器；`ctx.onTasksChanged(callback)` 监听本 Bot 的 Task 创建与删除，`ctx.onResume(callback)` 在电脑恢复运行时重新对齐时间。三个接口都返回取消函数，重载与退出自动清理；回调中的异步工作由宿主等待。
- 删除用户 Bot 时，删除定义及数据目录之前先停止后台。Task 删除不会停止整个 Bot，脚本通过 `onTasksChanged()` 和 `listTasks()` 自行清理对应业务配置。主程序只管理生命周期和发送接口，不解释每日重复、文件监听或其他业务规则。

```js
exports.setup = ctx => {
  const stop = ctx.setInterval(async () => {
    // 在这里检查 Bot 自己保存的业务配置，满足条件后唤起已有 Task。
    const tasks = await ctx.listTasks()
    if (tasks.length) {
      await ctx.send({ taskId: tasks[0].id, message: '检查本任务的最新进展' })
    }
  }, 60_000)
  return { dispose() { stop() } }
}
```

### 资讯 Bot

内置 `news`（资讯）为会话型。订阅存于 `data/subscriptions/<subscriptionId>.json`，旧配置沿用原任务编号作为订阅编号。查询可列出全部，新增传 create=true，更新指定 subscriptionId，删除另传 remove=true。清空对话保留订阅。检测到含 ctx.listTasks( 的旧版内置资讯后台 JS 时保留文件并运行新版默认脚本，以免误删配置。支持每日本地时间、主题、暂停与恢复，配置通过文件监听与 100 毫秒防抖生效，无需修改脚本或重启应用。

推送条数未指定时默认一条；用户指定多条时按要求执行，默认每条资讯分别调用一次 `send_notification`，仅在用户要求汇总时合并。订阅的条数和发送方式一并保存在 `topic` 中，不增加专用协议字段；定时唤醒文案的默认条数不能覆盖用户偏好。

每日规则、错过策略和触发去重全部在 `bots/news/background.js`，不扩展统一 Scheduler。脚本按下次每日时间设置一次性定时器，最长一小时重新对齐电脑本地时间；无启用订阅时不设业务定时器。配置变更由文件监听触发重算，电脑恢复运行由宿主事件触发，到点通过 `ctx.send` 继续资讯会话，由模型调用 `web_search / web_fetch / send_notification`。配置变化会中止旧版本在途唤醒，删除订阅会中止其在途自动唤醒；被中止回合不再晚写投递状态。应用关闭期间无法推送，错过超过一分钟跳过；先写 `data/deliveries/<subscriptionId>.json` 再派发，优先防止重复，崩溃可能漏一次，不自动重跑。脚本或配置变化不会撤回已经发送的通知。
