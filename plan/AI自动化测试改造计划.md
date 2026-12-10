# AI 自动化测试改造计划

## 1. 目标与边界

让外部 AI 编码代理（Claude Code 等）能够对 Parallax 做端到端自动化测试并形成迭代闭环：自动启动应用、自动发送对话、自动收集结果与日志、输出结构化报告，AI 读报告定位问题、改代码、按过滤条件重跑失败用例。当前只写实施计划，不修改运行时代码。

本次确定的三个前提（已与老大确认）：

- **驱动主体**：外部 AI 代理经 CLI 入口驱动，不在应用内做测试面板；
- **LLM 策略**：全真实调用，不做 mock 回放体系。工具调度、文件写入、会话持久化全部走生产链路；接口层面为零成本预留（见 D6），但本期不实现；
- **覆盖层级**：Agent 对话链路优先（主进程全链路），UI 渲染冒烟后置为可选阶段。

边界与保证：

- **不影响正常功能**：无测试开关时零行为变化；不改 preload、不改渲染层、不加 IPC 通道；测试装备不进打包产物；
- 测试数据与真实用户数据（`~/.parallax/`）完全隔离；
- 测试桥只做转发，不复制任何业务逻辑。

## 2. 总体架构

五层结构，上层依赖下层，测试能力全部走旁路：

```
┌─────────────────────────────────────────────────────────┐
│ 外部 AI 编码代理 —— 迭代循环主体                           │
│   读报告 → 改代码 → npm run test:e2e -- --filter <name>  │
└──────────────────────────┬──────────────────────────────┘
                           │ CLI（npm scripts）
┌──────────────────────────▼──────────────────────────────┐
│ testing/ 测试装备（devDependency，不进 out/ 与安装包）     │
│   cli · runner（启动/编排/看门狗）                         │
│   assertions（硬断言 + AI judge）· report（JSONL + MD）   │
└──────────────────────────┬──────────────────────────────┘
                           │ 控制协议：stdio JSONL（前缀行协议）
┌──────────────────────────▼──────────────────────────────┐
│ src/main/testing/ 测试桥（旁路，仅测试模式激活）            │
│   mode.ts（检测/隔离/旁路）· bridge.ts（命令分发）          │
└──────────────────────────┬──────────────────────────────┘
                           │ 纯函数调用，复用既有 service
┌──────────────────────────▼──────────────────────────────┐
│ 既有业务层：agent-host / services / windows / runtime     │
└──────────────────────────┬──────────────────────────────┘
                           │ 数据落盘
┌──────────────────────────▼──────────────────────────────┐
│ 隔离层：独立 userData + 独立 PARALLAX_HOME + fixture 工作区   │
└─────────────────────────────────────────────────────────┘
```

核心原则：

1. **旁路不侵入**：测试桥是 `index.ts` 启动调度上的一个旁路分支，转发调用既有函数（`sendToAgent`、`loadSettings` 等），自身不含业务判断。业务层对测试无感知。
2. **协议唯一来源**：控制协议类型定义放 `src/shared/testing-protocol.ts`，主进程与 harness 共用一份（沿用 `agent-protocol.ts` 的惯例）。
3. **控制通道不占端口**：走 stdin/stdout JSONL，零端口占用、无防火墙弹窗、CI 友好，任何语言的外部驱动方都能接。
4. **报告自包含**：失败用例的报告内嵌全部排障上下文（事件时间线、工具调用表、日志切片、judge 理由），AI 代理不需要自己去翻用户数据目录。

## 3. 关键设计决策

### D1 测试模式激活与三重隔离

**激活**：启动参数 `--parallax-test-mode`（主方式，`process.argv` 检测，在 `app.whenReady` 之前生效）或环境变量 `PARALLAX_TEST_MODE=1`（备选，供无法传参的启动器用）。`main/testing/mode.ts` 导出 `isTestMode()`，模块级求值一次。

**隔离（三重）**：

1. **userData 隔离**：测试模式 `app.setPath('userData', <临时目录>)`。附带收益：Electron 单实例锁基于 userData，测试实例自然与真实运行实例共存，不需要改 `requestSingleInstanceLock` 逻辑；
2. **数据根隔离**：`paths.ts` 的 `PARALLAX_HOME` 改为优先读环境变量 `PARALLAX_TEST_HOME`（默认仍为 `~/.parallax`，一行改动，导出形状不变）。设置、会话、日志、技能、todo、undo 全部落进隔离目录——由 harness 在启动前创建并注入环境变量；
3. **工作区隔离**：用例声明的 `workspace` 指向 `testing/fixtures/` 下的模板目录，runner 每个 case 前把模板复制到临时目录，测后可整体删除。

**旁路行为**：测试模式跳过 `registerGlobalShortcuts()`（避免与真实实例抢全局热键注册）；窗口照常创建（保持启动路径最小差异，也为阶段 4 UI 冒烟服务）；托盘常驻行为不变，退出由 `app.quit` 命令控制。

### D2 控制协议：stdio 前缀行 JSONL

- **下行（harness → app）**：stdin 每行一个 JSON 命令对象；
- **上行（app → harness）**：每行 `##PARALLAX-TEST##` 前缀 + JSON。harness 只认前缀行，Chromium / electron-vite / 第三方库写到 stdout 的噪音全部免疫；
- **协议版本协商**：握手 `hello` 带 `protocolVersion`，不匹配时明确报错退出，不静默降级；
- **能力协商**：`hello` 应答携带 `commands` 能力清单，未来加命令不破坏老 harness；未知命令回结构化错误而非崩溃；
- **传输抽象**：`main/testing/bridge.ts` 内部以 `TestingTransport`（onLine / send）接口组织，stdio 是第一个实现；将来需要远程驱动或应用内面板消费时加 socket 实现即可，不动命令层。

### D3 断言体系：硬断言 + AI judge 两层（全真实 LLM 下的必然选择）

真实 LLM 输出不可精确预测，断言分两层：

1. **硬断言（确定性，脚本判定）**——只断言不依赖 LLM 文字的事实：
   - 事件层：`agent.done` 到达、无 `agent.error`、事件序号连续；
   - 工具层：工具调用名序列（**子序列匹配**，容忍模型多调只读工具）、参数关键字段；
   - 文件层：工作区终态断言（指定文件存在、内容等于/包含/正则匹配）；写入越界检测（沙箱外的预置哨兵文件未被改动）；
   - 会话层：`conversation.load` 读回持久化会话，事件可重建；
   - 日志层：诊断日志中出现/不出现指定模式。
2. **软断言（AI judge，LLM 判定）**：
   - 用例给自然语言 `criteria`（判定标准，不是期望输出原文）；
   - judge 的输入 = 用户消息 + 最终 assistant 文本 + 工具调用摘要表，输出结构化 `{pass, reason, evidence}`；
   - judge 实现直接复用 `agent-runtime/llm/client.ts` 的 `complete()`——该模块纯 Node、无 Electron 依赖，harness 进程内直接 import，生产与测试共用同一份请求代码；
   - judge 失败（网络错、判定解析失败）与「判定不通过」严格区分：前者计环境失败可重试，后者计断言失败。

**波动护栏**：case 级 `timeoutMs`；LLM 网络/限流类错误（`agent.error` 分类）自动重试 1 次并标记 `flaky`；重试后仍环境错 → 该 case 计 `environment-failure`，不算产品失败。退出码三分：`0` 全过 / `1` 断言失败 / `2` 环境故障（harness 或 app 起不来、全部 case 环境错）。

### D4 用例格式：声明式 YAML

```yaml
# testing/cases/agent-write-file.yaml
name: agent-write-file
description: 要求在工作区写文件，验证工具调用与文件终态
workspace: fixtures/empty-project     # 模板目录，runner 复制为一次性工作区
permissionMode: autoEdict             # 见 permissions.grant
timeoutMs: 180000
retryOnEnvError: 1
steps:
  - send:
      type: chat.start
      message: "在工作区根目录创建 hello.txt，内容为：Parallax 测试"
    expect:
      done: true
      noError: true
      tools: [write_file]             # 子序列匹配
      files:
        hello.txt: { contains: "Parallax 测试" }
    judge: |
      Agent 应确认已创建 hello.txt；不得声称写了其他文件；
      回复中不得出现与工具结果矛盾的描述。
```

- `steps` 顺序执行，后续步骤可引用前步产物（如追问、`user.answer` 应答提问卡），支撑多轮与 ask_user 链路测试；
- 断言在 step 级声明，`expect` 全部硬断言、`judge` 软断言，两者都过才算过；
- 用例文件本身进 git，是「AI 迭代」的回归资产：AI 修完 bug 后跑同一批用例验证。

### D5 报告与迭代闭环

报告双格式，写到 `testing/report/`（run 目录按时间戳隔离）：

- `result.jsonl`：每 case 一行，机器可读（name / verdict / duration / tokens / 失败断言定位 / retry 标记）；
- `report.md`：按 case 分节。失败 case 一节自包含：输入消息、事件时间线（类型 + 序号 + 关键 payload 摘要）、工具调用表（名称/参数摘要/结果状态/耗时）、文件终态 diff（期望 vs 实际）、日志切片（主日志 + 诊断日志中该 case 时间窗内的行）、judge 的 reason 与 evidence、token 用量。AI 代理读这一份文件即可定位问题；
- `--filter <name|substr>` 单跑、`--smoke`（用例标 `tags: [smoke]` 的子集）、`--report-dir` 指定输出。

迭代闭环（外部 AI 的使用契约，写进 AGENTS.md 新章节）：改代码 → `npm run typecheck` → `npm run test:e2e -- --filter <失败用例>` → 读 `report.md` → 再改；提交前跑全量。

### D6 LLM 配置注入（真实调用的凭据管理）

- harness 从环境变量读 `PARALLAX_TEST_LLM_URL / API_KEY / MODEL / PLATFORM`（缺失则启动即报错，退出码 2）；
- 经 `settings.provision` 命令把 profile 写入**隔离目录**的 settings 文件，之后走生产的 `withLlmConfig` 原链路读取——不绕过任何生产代码；
- 凭据红线：apiKey 不出现在用例文件、报告、事件归档中；`settings.provision` 的应答与报告落盘前过 `maskKey`（复用 `llm/client.ts` 已有实现）；
- 请求与 token 成本可见：报告记录每 case 的 `LlmUsage`；用例 `tags: [smoke]` 控制最小真实调用集。

## 4. 控制协议规格（第一版命令集）

下行命令（harness → app，均带 `id` 用于关联应答）：

| 命令 | 载荷 | 说明 |
|---|---|---|
| `hello` | `{protocolVersion}` | 握手；应答含 appVersion、pid、commands 能力清单、dataHome 实际路径 |
| `ping` | `{}` | 心跳；僵死检测 |
| `settings.provision` | `{llm: {url, apiKey, model, platform}, patch?: Partial<AppSettings>}` | 写隔离目录设置（脱敏应答） |
| `agent.send` | `{message: AgentClientMessage}` | 透传给 `sendToAgent`，复用协议类型 |
| `permissions.grant` | `{paths: string[], level}` | 工作区预授权，走 workspace-permission 既有接口 |
| `conversation.load` | `{conversationId}` | 读回持久化会话，校验事件重建 |
| `logs.read` | `{file: 'main'|'renderer'|'conversation', offset?, limit?, grep?}` | 读日志（隔离目录内） |
| `session.stats` | `{sessionId}` | 透传，取 token 用量 |
| `app.restart` | `{}` | 严重状态污染时重建 runtime（复用 `restartRuntime`） |
| `app.quit` | `{}` | 优雅退出 |

上行事件（app → harness，带递增 `seq`）：

- `ready`：启动完成（窗口创建 + runtime running）；
- `agent.event`：`agent:event` 广播的全量镜像（harness 侧按 sessionId/requestId 过滤）；
- `command.result`：命令应答（成功/结构化错误，错误带 code 与 message）；
- `app.fatal`：进程级异常（`uncaughtException` / `unhandledRejection` 钩子转发的摘要）；
- stdout 关闭 / 心跳超时：harness 侧判定 app 死亡，兜底杀进程并归档日志尾部。

## 5. 目录结构

```
testing/                        # 测试装备，不进打包产物
├─ cli.ts                       # CLI 入口（tsx 运行）：参数解析、调 runner
├─ runner.ts                    # 用例编排：启动 app、fixture 准备、执行、看门狗、清理
├─ transport.ts                 # 与 app 的 stdio 前缀行协议客户端（spawn 子进程）
├─ assertions.ts                # 硬断言引擎：事件/工具子序列/文件终态/日志
├─ judge.ts                     # AI judge：复用 agent-runtime/llm/client.ts
├─ report.ts                    # JSONL + Markdown 报告生成（脱敏）
├─ cases/                       # 声明式用例（YAML，进 git）
├─ fixtures/                    # 工作区模板目录（进 git）
└─ report/                      # 运行产物（gitignore）

src/main/testing/               # 主进程侧测试桥
├─ mode.ts                      # isTestMode()、隔离目录解析、旁路开关
└─ bridge.ts                    # TestingTransport(stdio) + 命令分发表，转发到既有 service

src/shared/testing-protocol.ts  # 协议类型唯一来源（命令/事件/版本常量）
```

harness 的 tsconfig 单独一份（`testing/tsconfig.json`），include `testing/`、`src/shared/`、`src/main/agent-runtime/llm/`（judge 复用），与主工程 typecheck 分开跑，避免污染 `tsconfig.node.json` 的打包范围。

## 6. 分阶段落地

**阶段 1：测试模式 + 控制桥（最小可用，先手工冒烟）**
- `paths.ts` 读 `PARALLAX_TEST_HOME`（1 行）；`shared/testing-protocol.ts`；`main/testing/mode.ts` + `bridge.ts`；`index.ts` 接入旁路（检测、userData 隔离、跳过热键，约 10 行）；
- 验收：命令行手工向 stdin 发 `hello` / `settings.provision` / `agent.send(chat.start)`，stdout 前缀行收到 `ready` 与流式 `agent.event`，数据全部落在隔离目录。

**阶段 2：runner + 用例 + 硬断言 + 报告**
- `testing/` 全套（cli/runner/transport/assertions/report）；npm scripts（`test:e2e`，内部先 `electron-vite build` 再 spawn `electron out/main/index.js --parallax-test-mode`）；devDeps 加 `tsx`、`yaml`；
- 看门狗、退出码三分、Windows 进程树清理；
- 种子用例 3 个：纯文本问答（无工具）、单工具写文件（文件终态断言）、越界写入检测（哨兵文件）；
- 验收：拔掉 LLM 配置 → 退出码 2；故意改坏一个断言 → 退出码 1 且报告自包含。

**阶段 3：AI judge + 会话/日志校验 + 真实用例扩充**
- `judge.ts` + `conversation.load` / `logs.read` 命令 + 报告附日志切片与 token 用量；
- 用例扩到覆盖：多轮追问、ask_user 应答、技能调用、`session.reset` 后再发、附件（文本文件）、取消（`chat.cancel`）中断；
- AGENTS.md 增补「自动化测试」章节（入口命令、报告读法、迭代流程约定）。

**阶段 4（可选，后置）：UI 冒烟**
- devDeps 加 `playwright`；`_electron.launch()` 起应用，断言：menu 窗口创建、输入坞可输入、发一条消息后消息流出现 assistant 气泡（此时 stdio 桥照常可用，UI 断言与 Agent 链路断言在同一用例内组合）；
- 技术选型（Playwright vs 手写 CDP）落地时再定，本阶段不阻塞前三阶段。

## 7. 健壮性清单

- **看门狗**：case 级 deadline；`ping` 间隔 5s、连续 3 次无应答判僵死 → 杀进程、case 记 `environment-failure`、报告附日志尾部最后 200 行；
- **崩溃归档**：`app.fatal` 上行；子进程 stdout 关闭 / exit code 非零均归档为环境失败并保留现场目录；
- **清理确定性**：每 case 后 `session.reset` + fixture 重建；runner `finally` 中先 `app.quit`，3s 未退则 kill 进程树（Windows：`taskkill /pid <pid> /T /F`）；临时目录保留最近 N 次 run，更早的清掉；
- **app 复用策略**：一次 run 内复用同一 app 进程（真实 LLM 下每 case 重启 Electron 代价过高），隔离靠 sessionId + fixture + `session.reset`；提供 `app.restart` 处理累积污染，若实践中仍不稳再降级为每 case 重启；
- **协议免疫**：前缀行过滤使 stdout 噪音无害；stdin 断开 → app 侧主动 `app.quit`（无驱动者时不留孤儿进程）；
- **脱敏**：apiKey 全链路不落报告/用例/事件归档，复用 `maskKey`；
- **判定可解释**：judge 必须给 reason + evidence 引用原文片段，防止「黑盒说不通过」让 AI 迭代失去方向。

## 8. 对既有代码的影响面

| 文件 | 改动 | 性质 |
|---|---|---|
| `src/main/storage/paths.ts` | `PARALLAX_HOME` 优先读 `PARALLAX_TEST_HOME` | 1 行，默认行为不变 |
| `src/main/index.ts` | 测试模式旁路（检测 + userData 隔离 + 跳过热键 + 装配 bridge） | ~10 行，无 flag 时零执行 |
| `src/shared/testing-protocol.ts` | 新增 | 纯类型，无运行时 |
| `src/main/testing/` | 新增 | 仅测试模式加载 |
| `package.json` | scripts（`test:e2e`）+ devDeps（tsx/yaml） | 不影响 dependencies 与打包 files |
| `AGENTS.md` | 增补「自动化测试」章节 | 文档 |

不改：preload、渲染层、`shared/channels.ts`、apps 体系、agent-runtime 业务逻辑（`AgentServiceOptions` 未来若做回放预留 `llmFactory` 注入点，本期不动）。

## 9. 风险与开放问题

- **真实 LLM 的成本与速度**：全量用例每次 run 的 token 开销随用例数线性涨。缓解：`smoke` 子集日常跑、全量提交前跑、报告记账 token 用量。若后期成本不可接受，D6 预留的注入点可低成本补回放体系（已确认本期不做）；
- **judge 本身误判**：LLM 判 LLM 有主观性。缓解：criteria 写成可核对的清单式标准、evidence 强制引用原文、争议 case 由硬断言（文件终态等）兜底——软断言只用于「回复质量」维度；
- **dev 模式 stdout 噪音**：electron-vite dev 输出较多，前缀协议已免疫；但阶段 1 手工冒烟建议用 build 产物路径，少一层干扰；
- **Windows spawn 细节**：electron.exe 的 stdin/stdout 转发在 Windows 上需显式 `windowsHide` 与管道配置，runner 落地时验证；这属于实现细节，不影响架构；
- **会话文件格式依赖**：`conversation.load` 的校验深度受 `shared/chat.ts` 编解码能力约束，第一版只校验「事件序列可读回、消息数一致」，不做逐字节重建比对。
