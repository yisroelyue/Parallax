# 自动化测试指南

Parallax 自动化测试的使用与用例编写指南。装备与架构（cli / transport / runner / judge / report / 隔离策略 / 报告命名）见 `AGENTS.md` 的「自动化测试」节；本文件讲**怎么测**——即席测试（`npm run t`）与 YAML 用例。

用例文件放 `testing/cases/<name>.yaml`；目录模板放 `testing/fixtures/<dir>/`（保持最小、确定，不放无关的大文件）。

## 会话实体

后端是「每个实体一条会话」，`chat.start` 的 `sessionId` 就是实体 key：

| 实体 key | 含义 | 数据目录 |
|---|---|---|
| `agent` | 主 Agent（缺省） | `sessions/agent/<timestamp>/` |
| `bot:<id>` | 发起 Bot 调用的模板入口 | 无当前会话 |
| `task:<botId>:<taskId>` | 可继续的持久任务 | `tasks/<taskId>/<timestamp>/` |
| `run:<botId>:<executionId>` | 一次性执行诊断 | `bot-runs/<executionId>/<timestamp>/` |

- Bot 直接调用可以使用 `chat.start` + `sessionId: bot:<id>` 发起；runner 按终态返回的实际实体更新目标，之后 `${sessionId}` 即该具体任务／执行。持续任务可继续，一次性需重新发起。
- 一次性委托可声明 `expect.botResult: { botId: lingo, contentMatches: '原文：' }`，等待唯一成功的 `bot.result` 展示事件；不再断言主 Agent 完成通知。
- 每个会话目录含 `meta.json`、`conversation.json`（消息与 `toolEvents` / `fileChanges`）、`requests.jsonl`、`logs.jsonl`，以及 `attachments/`、`files/`、`screenshots/`、`tmp/`。没有 current/history 包装，也没有归档目录。
- 清空会话（`session.clear`）= 给旧目录写结束标记 + 新建一个时间戳目录；旧目录保留，当前会话换到新目录。
- 每个用例开始前 runner 自动发 `conversation.reset`：删除 `sessions/`、`tasks/` 与 `bot-runs/` 根、清空记忆库并复位 runtime，case 之间互不污染。

## 即席测试（`npm run t`）

不写用例文件，直接测一个点。日常迭代先用它做探针，确认行为后 `--save` 固化成回归用例。

```powershell
# 纯观察（不带断言）
npm run t -- '读取 ${caseDir}/notes.txt，告诉我秘密数字' --fixture empty-project

# 带硬断言
npm run t -- '在 ${caseDir}/hello.txt 创建文件，内容为 Parallax 测试成功' --fixture empty-project `
  -t write -f "hello.txt:contains=Parallax 测试成功"

# 多轮 + 软判定
npm run t -- "建一个 todo：买牛奶" --send "再建一个：写周报" -j "回复应确认两条待办"

# 确认后固化（写入 testing/cases/<name>.yaml）
npm run t -- '在 ${caseDir}/hello.txt 创建文件 ...' --fixture empty-project -f "hello.txt:contains=Parallax 测试成功" `
  --save agent-write-hello
```

| 参数 | 说明 |
|---|---|
| 位置参数 / `--send` | 消息正文；多个参数按顺序成为多轮 |
| `--fixture` | `testing/fixtures/` 下的模板 |
| `-d, --dir` | 任意目录（**复制**成一次性用例目录，不动原目录） |
| `--data` | 数据目录，内容**合并进隔离数据根**（可重复；如 `--data ~/.parallax/bots` 注入用户 Bot） |
| `-t, --tools` | 工具调用子序列，逗号分隔 |
| `-f, --file` | `路径:exists` / `:contains=文本` / `:equals=文本` / `:matches=正则`，可重复 |
| `-j, --judge` | 自然语言判定标准（走 judge） |
| `--answer` | 自动回答 ask_user 提问；只能配一条消息 |
| `--save` / `--force` | 固化成 YAML / 覆盖同名 |
| `--timeout` / `--stall` | 每步总超时 / 停滞阈值，单位秒 |
| `--retry` | 环境失败重试次数，默认 0（即时优先） |
| `--json` | 结束输出一行结构化 JSON |
| `--verbose` / `--quiet` | 更多预览 / 只留失败与结论 |

约定：

- `-t` / `-f` / `-j` 只作用于**最后一步**（多轮时中间步骤只要求正常结束）。
- `--answer` 自动展开成「提问 → 应答」两步。
- `-d` 复制时跳过 `node_modules`、`.git`、`out`、`release`、`dist` 与 `testing/report`。
- `--data` 与 `-d`/`--fixture` 互补：fixture 进用例目录（文件断言、`${caseDir}`），data 进数据根（应用能读到的 `~/.parallax` 世界，如用户 Bot）。固化成 YAML 时项目内路径存相对路径；指向用户目录的绝对路径不宜提交，先整理成 `testing/data/` 模板再固化。
- 退出码同全量：`0` 通过 / `1` 断言失败（产品问题）/ `2` 环境失败。
- `-d` 的目录无法固化（YAML 只认 fixtures 目录名）。
- 消息中使用 `${caseDir}` 引用本次用例目录的绝对路径；文件工具只接受绝对路径。
- 即席测试固定使用主 Agent 会话（`agent`）；测 Bot 直接对话请写 YAML 用例并用 `to`。
- 测试模式隔离应用数据与用例目录；Agent 的文件和命令工具仍能访问磁盘上的其他路径。

## 终端输出

测试的**主通道是 stdout**，`report.md` 只是失败证据袋（完整时间线、回复全文、日志切片）。正常形如：

```
▶ agent-write-file (1/3) fixture: empty-project
  [1/1] 在用例目录创建 hello.txt...
      → write hello.txt
  ✓ 3.2s
```

失败当场展开断言详情，并给出可复制的复跑命令：

```
  [1/1] ...
      → read hello.txt
  ✗ 5.1s
      ✗ 文件不存在: hello.txt
  ↻ npm run test:e2e:nobuild -- --filter agent-write-file
```

`--bail` 首个失败即停；`--failed` 只重跑最近一次非 pass 的用例；连续 `--stall` 秒无任何事件且无运行中工具即判停滞（默认 90s）。

失败/环境失败用例会采集当前 Agent 会话的 `logs.jsonl`（`logs.read target: 'conversation'`）与主日志切片，写进报告。

## 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✓ | 唯一用例名；`--filter` 按它子串匹配；报告小节标题 |
| `description` | | 一句话说明 |
| `tags` | | `[smoke]` 进最小集（`--smoke`） |
| `fixture` | | fixtures 下的模板目录名；每次尝试复制成一次性用例目录 |
| `data` | | 数据目录列表（绝对路径或相对项目根）；内容合并进隔离数据根，供应用读取（如用户 Bot） |
| `timeoutMs` | | 每步等终态超时，默认 180000（真实 LLM 留余量） |
| `retryOnEnvError` | | 环境失败重试次数，默认 1 |
| `frozen` | | 用例目录相对路径列表；case 结束时内容必须与初始一致（防误改哨兵） |
| `steps` | ✓ | 非空步骤数组 |

## step 字段

```yaml
steps:
  - send:                     # ClientMessage 字面量，type 必填
      type: chat.start
      payload:
        message: 在 ${caseDir}/hello.txt 创建文件，内容为一行：Parallax 测试成功
    to: agent                 # 本步目标实体（缺省 agent；后续步骤沿用）
    expect:                   # 硬断言（确定性事实）
      done: true              # 默认 true：必须收到 agent.done
      noError: true           # 默认 true：不得出现 agent.error
      tools: [write]          # 工具调用名子序列（顺序匹配，允许中间多调只读工具）
      maxToolCalls: 8         # 防失控循环
      question: true          # 只等 session.question（ask_user 用例，配 ${questionId}）
      sessionStatus: idle     # 轮询目标会话到指定状态（idle / running / waiting_user）
      lastAssistantMatches: '原文：'      # 目标会话最近一条 assistant 必须匹配
      lastAssistantNotMatches: '任务失败'  # 目标会话最近一条 assistant 不得匹配
      mainNotice: true        # 主 Agent 会话里必须出现「【Bot ...】」内部通知
      files:                  # 用例目录文件终态断言（路径相对根、正斜杠）
        hello.txt: { contains: "Parallax 测试成功" }
        other.txt: { exists: false }
    judge: |                  # 软断言（自然语言判定标准）
      回复应确认已创建 hello.txt；不得声称创建了其他文件。
```

- `to` 是**步骤级**字段：不写时沿用上一步的值，整份用例都没写则默认 `agent`。
- `terminal` 可自定义等待的终态事件，缺省 `agent.done`；Bot 直接对话也以 `agent.done` 结束，不需要 `bot.started`。
- `sessionStatus` 会轮询到状态满足或超时；超时按断言失败处理，详情写出期望状态与实际状态。
- `lastAssistantMatches` / `lastAssistantNotMatches` 读取目标会话 `conversation.json` 里最近一条 `role: assistant` 的消息，忽略大小写。
- `mainNotice` 检查主 Agent 会话是否存在 `internalEvent: true` 且以「【Bot 」开头的消息。

### Bot 直接对话

```yaml
steps:
  - send:
      type: chat.start
      payload:
        message: 把「会议改到下午三点」翻译成英文
    to: bot:lingo
    expect:
      done: true
      noError: true
      sessionStatus: idle
      lastAssistantMatches: '原文：'
      lastAssistantNotMatches: '任务失败'
```

提问/回答链路同样沿用 `to`：第一步 `expect.question: true`，下一步发 `user.answer`，`questionId` 写 `${questionId}`；runner 会把同一个 `to` 注入 `sessionId`。

### 主 Agent 委托 Bot

主 Agent 回合只断言工具调用与终态；Bot 结果在 Bot 自己的会话里，异步完成后主 Agent 会话会追加一条内部通知。用命令步骤轮询两个实体：

```yaml
steps:
  - send:
      type: chat.start
      payload:
        message: 请用 delegate_to_bot 把翻译任务委托给「Lingo」Bot，不要自己翻译，也不要等待。
    expect:
      tools: [delegate_to_bot]
      maxToolCalls: 6

  - command:
      cmd: session.get
      entity: bot:lingo
    expect:
      sessionStatus: idle          # 轮询到 Bot 任务结束
      lastAssistantMatches: '原文：'
      lastAssistantNotMatches: '任务失败'

  - command:
      cmd: session.get
      entity: agent
    expect:
      mainNotice: true             # 委托完成通知
```

## 命令步骤（session.get / session.clear）

命令步骤与 `send` 二选一：直接调测试桥能力，不经过 Agent。`session.get` / `session.clear` 的 `entity` 缺省为当前 `to`（默认 `agent`）。

`session.get` 应答即会话快照：

```json
{
  "entity": { "kind": "bot", "id": "lingo" },
  "sessionId": "20261130-162256-123",
  "status": "idle",
  "messages": [{ "role": "user", "content": "…" }, { "role": "assistant", "content": "…" }]
}
```

`session.clear` 应答为 `{ sessionId }`（新建会话目录的 id）。

```yaml
steps:
  - command:
      cmd: session.get
      entity: agent
    expect:
      resultPaths: [sessionId]        # 应答对象里必须非空的点路径

  - command:
      cmd: session.clear
      entity: agent
    expect:
      resultPaths: [sessionId]
      sessionIdChanged: true          # 新 id 必须与清空前观察到的不同

  - command:
      cmd: session.get
      entity: agent
    expect:
      resultEquals:                   # 应答字段等值（数值带 1e-6 容差）
        'messages.length': 0
        status: idle
```

`resultPaths` / `resultEquals` / `resultNear`（数值容差，路径 → `[期望, 容差]`）对任意命令应答都可用。`sessionStatus` / `lastAssistantMatches` / `lastAssistantNotMatches` / `mainNotice` 在 `session.get` 步骤上会先轮询到条件满足再断言。

**photo 子应用**（渲染层逻辑，如剪裁）：`photo.open` 打开图片并等页面/图片就绪（每次调用关旧窗开新窗，跨用例隔离），`photo.call` 驱动页面注册的**真实组件函数**（非平行实现）。页面测试钩子只在测试模式暴露（窗口 URL 带 `parallax-test=1`，由主进程注入），生产零暴露。

```yaml
steps:
  - command: { cmd: photo.open, file: '${caseDir}/crop-src.bmp' }
  - command: { cmd: photo.call, action: selectRatio, args: ['1:1'] }
  - command: { cmd: photo.call, action: applyCrop }
  - command: { cmd: photo.call, action: snapshot }
    expect:
      resultEquals: { outWidth: 100, outHeight: 100 }
```

可用动作（`renderer/src/apps/photo/testing.ts` 是唯一来源）：`snapshot`（状态快照）/ `renderStats`（全尺寸渲染的尺寸 + 半区平均色）/ `selectRatio` / `applyCrop` / `cancelCrop` / `setDraft`（直接设草稿，满幅归一化空间）/ `dragDraft`（合成指针拖手柄，归一化位移）/ `rotate` / `flip` / `undo`。fixture 由 `testing/fixtures/photo-crop/make-fixture.mjs` 确定性生成（左红右蓝 200×100 BMP）。

字符串值支持占位符 `${questionId}` / `${sessionId}`（当前实体 key） / `${caseDir}`。命令显式失败（桥返回错误）按产品失败处理，传输断连/超时仍按环境失败处理。

Bot 自动化检查：`npm run test:bot` 运行不依赖模型的定义解析与工具权限检查；`npm run test:e2e:nobuild -- --filter bot-` 运行真实模型的用户直调与主 Agent 委托用例。端到端用例会从当前用户配置读取模型凭据，并在隔离数据根运行。轨迹模块有独立的确定性检查：`npm run test:trace`。

通知与唤醒检查：`npm run test:wake` 使用本机 LLM 替身验证消息通信方向、旧消息兼容、委托默认唤醒与显式关闭、多 Bot 结果合并、等待用户回答、主动上报、失败和取消、停止/清空后晚到结果，以及自动回合派生委托默认不继续唤醒。所有数据写入临时隔离目录，不调用外部模型。

## 约定与坑

- `requestId` / `sessionId` 由 runner 注入，不用写；`sessionId` 取本步的 `to`（默认 `agent`）。同一 case 多步默认共享同一个实体，上下文连续；需要切到 Bot 时显式写 `to: bot:<id>`。
- 每个 case 开始前 runner 会发一次 `conversation.reset` 清空所有实体会话与记忆库，case 之间互相隔离（记忆会注入 system 前缀，残留会污染后续用例）。
- **ask_user 链路**：第一步 `expect.question: true`，下一步发 `user.answer`，`questionId` 写 `${questionId}`（引用本 case 最近一次提问）；`user.answer` 的 `sessionId` 自动使用同一个 `to`。
- **工具名必须写实际注册名**（以 `agent-runtime/tools/*-tools.ts` 的 register name 为准，不是文件名）：`read` / `write` / `edit` / `delete` / `execute_command` / `delegate_to_bot` / `read_bot_session` / `ask_user_question` / `remember` / `forget` / `list_memories`。
- **懒加载工具需要先 `load_tools`**：`remember` / `forget` / `schedule_wake` / `list_scheduled` / `cancel_scheduled` / `read_bot_rules` / `update_bot_rules` 默认不在请求的工具列表里。断言工具序列时写成 `load_tools, schedule_wake` 这样的子序列（自动回合的预激活工具除外）。`list_memories` 已改为常驻工具，可直接调用、不需要 `load_tools`。
- **断言分工**：硬断言只测确定性事实（文件终态、工具序列、终态事件、会话状态、最后一条 assistant 的结构标记、错误码）；回复质量用 `judge`，标准写成可核对清单。**不要用 `contains` 硬断言 LLM 回复原文**——模型措辞每次不同。
- Bot 的结构化结果在展示前会被 Bot 自己的 `formatResult` 格式化（如翻译 Bot 输出「原文 / 语言 / 定义」块），`lastAssistantMatches` 应针对格式化后的标记，不要假定模型原始 JSON。
- 委托完成通知以「【Bot <name>】委托完成/失败/取消」开头，作为 `internalEvent` 追加到主 Agent 会话；用 `mainNotice: true` 断言，不要依赖即时事件（通知可能晚于主回合结束）。
- 环境失败（LLM 网络/凭据/judge 故障）自动重试且不算产品失败；断言失败才是产品问题。
- 新增用例先 `--filter <name>` 单跑，再进全量；YAML 不在 typecheck 覆盖范围内，字段拼写错误只在运行时暴露。

## 运行

```powershell
npm run test:e2e:nobuild -- --filter <用例名子串>   # 单跑（复用上次 out/）
npm run test:e2e:nobuild -- --failed               # 只重跑最近一次失败的用例
npm run test:e2e:nobuild -- --bail                 # 首个失败即停
npm run test:e2e -- --smoke                        # 最小集（先 build）
npm run test:e2e -- --json                         # 结束输出一行结构化 JSON
```
