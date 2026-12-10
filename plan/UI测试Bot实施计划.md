# UI 测试 Bot（Probe）实施计划

> 定位：内置 Bot「Probe」（id `ui-test`，别名「测试 / test / test bot」），代替人手做桌面应用的 UI 自动化测试：**聚焦窗口 → 键鼠操作 → 截屏观察 → 判断 → 输出测试结论与截图证据**。
> 本计划只覆盖 Bot 形态；`plan/Agent截屏与电脑操作实施计划.md` 是主 Agent 电脑操作的另一条线，两者结论互不冲突，可各自推进。

---

## 一、已拍板的关键决策

| 决策点 | 结论 | 理由 |
|---|---|---|
| Bot 形态 | **内置 Bot**（TS 实现随应用打包） | 键鼠需要原生依赖 koffi，用户 Bot 无法随目录分发二进制；内置也便于做确定性测试 |
| 键鼠底层 | **koffi → user32.dll `SendInput`** | N-API 预编译产物，Electron 38 免 rebuild；毫秒级、支持 Unicode 与滚轮；避免 PowerShell 子进程 0.3~0.6s/次 的延迟 |
| 截屏 | **Electron `desktopCapturer` + `nativeImage`** | 零新依赖，主进程内可直接用 |
| 工具范围 | 10 个自有工具 + 共享 `ask_user_question` | UI 测试先聚焦目标窗口；敏感操作需调用现有提问工具确认 |
| 定位 | **UI 自动化测试**（非通用 computer use） | rules.md 按测试流程与安全约束写，工具面收窄 |
| 视觉回传 | **历史只存文本占位；最近 2 张图在请求组装时贴在消息尾部** | 见第五节：既不破坏前缀缓存，又不让图片成本随步数平方增长 |
| 步数/超时 | `maxSteps: 24`，`timeoutMs: 600_000` | 一个场景约 8~15 步；24 步同时是 token 失控上限 |

---

## 二、总体架构

```
主 Agent / 用户 @Probe
   │ delegate_to_bot / 直调
   ▼
bot/manager.ts（既有 Bot 执行循环）
   │ 作用域 ToolRegistry：白名单 = 10 个自有工具 + 共享 ask_user_question
   ▼
bots/ui-test/                          ← 新增内置 Bot 目录
   ├─ index.ts        BotModule：definition + 工具注册
   ├─ tools.ts        10 个工具的参数 schema 与执行入口
   ├─ rules.md        测试流程规范 + 成本纪律 + 安全约束
   ├─ avatar.svg
   └─ native/         底层实现（全部惰性初始化，首次调用才加载 dll）
      ├─ queue.ts     模块级串行队列（键鼠/截屏全部排队）
      ├─ screen.ts    截屏：desktopCapturer + nativeImage
      ├─ input.ts     键鼠：koffi → SendInput
      ├─ windows.ts   窗口：EnumWindows / SetForegroundWindow
      └─ keys.ts      键名 → VK 映射表
```

主 Agent 的工具面**不新增**任何电脑操作工具：能力只在本 Bot 的作用域注册表里存在，主 Agent 经 `delegate_to_bot` 使用。

---

## 三、工具集（10 个自有工具 + 1 个共享工具）

| 工具 | 参数 | 行为 |
|---|---|---|
| `screenshot` | `display?`、`region?{x,y,width,height}`（虚拟屏物理坐标）、`maxWidth?`（默认 1280）、`delayMs?`（默认 250，上限 3000） | 等待 → 截屏 → 裁剪 → 压成 JPEG（q0.65）作为视觉图；原分辨率 JPEG（q80）存 `~/.parallax/bots/ui-test/data/screenshots/<runId>/NNN.jpg` 作证据；文本结果含：截图序号、视觉图尺寸、原图区域原点与尺寸、缩放比、显示器/虚拟屏边界、scaleFactor、前台窗口标题、证据路径 |
| `keyboard_type` | `text`、`enterAfter?`（默认 false）、`waitAfterMs?`（默认 200） | `KEYEVENTF_UNICODE` 逐字符输入，中文/emoji 直接支持（代理对拆两个事件） |
| `key_press` | `keys[]`（如 `["ctrl","s"]`）、`waitAfterMs?`（默认 200） | VK 码映射；按序按下、反序释放 |
| `mouse_click` | `screenshotId`、`x`、`y`、`button?`（默认 left）、`clicks?`（1/2）、`waitAfterMs?`（默认 300） | 从视觉图坐标换算后移动并点击；双击间隔 80ms |
| `mouse_move` | `screenshotId`、`x`、`y`、`waitAfterMs?`（默认 100） | 从视觉图坐标换算后瞬时移动（V1 不做轨迹动画） |
| `mouse_drag` | `screenshotId`、`fromX`、`fromY`、`toX`、`toY`、`waitAfterMs?`（默认 300） | 同图两端坐标换算后，左键按住 → 直线插值（约 100ms）→ 释放 |
| `mouse_scroll` | `screenshotId`、`amount`（正=上，负=下）、`x`、`y`、`waitAfterMs?`（默认 200） | 从视觉图坐标换算后滚动，`WHEEL_DELTA=120` |
| `list_windows` | — | 可见顶层窗口（z 序），最多 20 条：标题（截 60 字符）、hwnd、pid、进程名、矩形、最小化/前台标记 |
| `focus_window` | `title?`（不区分大小写包含匹配）或 `hwnd?` | 最小化则 `SW_RESTORE` → `SetForegroundWindow`（被前台锁挡住时用 `AttachThreadInput` + ALT 技巧重试），返回前台窗口信息 |
| `wait` | `ms`（≤ 5000） | 可中止的等待；仅在明确需要长等待时用，普通动作已自带 `waitAfterMs` |

**坐标约定（写进 rules.md）**：模型在工具参数里填写**视觉图像素坐标 + 截图序号**；鼠标工具根据该截图保存的 `region` 原点、原图尺寸与视觉图尺寸，统一换算为虚拟屏物理坐标，再用 `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK` 归一化。`region` 入参本身使用虚拟屏物理坐标。鼠标工具若缺截图序号、截图不属于本任务、截图后目标窗口或显示布局改变、坐标超出视觉图或换算后越出虚拟屏，直接拒绝并要求重截。`mouse_drag` 的两端必须基于同一张图。缩图、区域裁剪、多屏负坐标与非整数缩放比都要做确定性测试；不预设 Electron 截图与 SendInput 天然同一 DPI 坐标系，先按第十节实测校准。

共享工具 `ask_user_question` 加入 Bot 白名单，沿用现有 `ctx.askUser` 链路；它不属于 10 个自有工具。

**合并等待的用意**：每一步操作都要等 UI 反应，若让模型「操作 → wait → 截屏」，一趟任务多出 5~10 次 LLM 往返（每次 4~11s）。把这些等待做进工具默认参数，**减步数 = 同时减速度和 token**。

---

## 四、视觉回传链路（本计划的核心改动）

### 4.1 问题

工具结果目前只能以纯文本进上下文（`bot/manager.ts:317` 的 `role:'tool'` 消息）。UI 测试必须让模型「看到」截图，而两种朴素做法都有硬伤：

- **图片留在历史消息里**：每步请求都重发全部历史图，24 步累计输入约 50 万 token（平方增长）；
- **滚动降级旧图**：改写历史消息内容，前缀缓存从改动点起全部失效（现虽未启用缓存，但迟早要启用，`client.ts:13` 已留好 usage 统计位）。

### 4.2 方案：历史永远只存文本，图片是请求尾部的附注

```
messages（内存/轨迹里的历史，只追加、永不改写）：
  [system, user 任务, assistant, tool「[截图 #1] 1280×720｜已存 <绝对路径>」, assistant, ...]

请求组装时（client.ts 转换层，provider 无关）：
  [... 历史原样 ...] + 合成的 user 消息：说明文本 + 最近 2 张图
```

- 图片永远不进 messages 数组，历史是纯只追加流 → 启用 prompt cache 后前缀完美命中；尾部合成消息每次重建，天然在缓存断点之外；
- 上下文长度每步只有约 10k token（前缀 + 文本历史 + 工具 schema + 2 张图），不会撑爆窗口；
- 最近两张图用于比较操作前后；每张图在附注中标明截图序号及采集时的动作序号。发生键鼠操作后，旧图标为过期，下一次需要据画面决策时先重截；历史图仅用于比较和证据留档。

### 4.3 文本占位格式

```
[截图 #3] 视觉图 1280×720｜原图区域 x=-1920,y=0,w=1920,h=1080｜动作序号 5｜已存 C:\Users\<用户>\.parallax\bots\ui-test\data\screenshots\<runId>\003.jpg
```

截图序号供鼠标工具和报告引用；视觉图尺寸是模型填写鼠标坐标的参照系；原图区域与缩放比供工具换算；动作序号用于标记画面是否过期；绝对路径供用户验收及最终报告引用。换算元数据由工具在任务内保存，不信任模型回传的原点或缩放比。

### 4.4 代码契约

**`tools/types.ts`** 新增通用约定（不绑定本 Bot）：

```ts
export interface ImageToolOutput {
  text: string
  image?: { mediaType: 'image/png' | 'image/jpeg'; data: string }  // base64，仅内存
}
export function isImageToolOutput(value: unknown): value is ImageToolOutput
```

**`bot/manager.ts`**：

- 每个任务维护 `tailImages: Array<{ text: string; image; actionSeq: number }>`，工具返回 `ImageToolOutput` 时 push 并 `slice(-2)`（常量 `MAX_TAIL_IMAGES = 2`，对任何 Bot 通用）；键鼠动作使旧图过期，合成附注明示过期状态，不把旧图称作当前画面；
- `tool_result` 过程事件与 `messages.push` 的 tool 消息 content **只用 `text`**，base64 不进落盘、不进 IPC 事件；
- 每步 `streamComplete(..., trace, { tailImages })`。

**`llm/client.ts`**：

- `streamComplete` 增加可选参数 `tail?: { caption: string; images: ImagePart[] }`；
- 两个 body 构建器在 `toOpenAiMessages` / `toAnthropicMessages` **之后**追加：
  - OpenAI：末尾 push 一条 `role:'user'`、content 为 `[text, image_url...]` 数组的消息（各兼容网关对 user 图片消息支持最稳）；
  - Anthropic：若末尾已是 user（tool_result 批次），把 `[text, image...]` 块追加到该消息 content 末尾（tool_result 块仍在最前，符合 API 要求）；否则 push 新 user 消息；
- 图片按时间顺序排列（#n-1 在前、#n 在后），caption 写明各图序号、动作序号、过期状态及「鼠标参数使用视觉图像素坐标」；
- 第十节先用实际配置验证完整的 assistant 工具调用 → tool 结果 → 临时 user 图片附注序列，兼查模型是否把附注误认成新任务。若目标网关拒绝该序列，或模型误认，则该配置下停止视觉任务并报明确错误；先设计并验证保持工具调用配对、历史只追加且不重复发送全量图片的替代消息结构，再开放使用，不静默降级成无图操作；
- 400 兜底重试路径同样携带 tail。

**`trace-log.ts`**：现有脱敏已覆盖——OpenAI 的 `image_url.url`（`data:` 前缀）与 Anthropic 的 `source.data`（超 1024 字符）都会被替换为长度占位，base64 不落 `trace.jsonl`；只需补一个 `test:trace` 用例锁住该行为。

**`agent/runtime.ts`**：`serializeToolResult` 同步识别 `ImageToolOutput`（返回 `text`）。主 Agent V1 不注册任何图片工具，此改动只是契约一致性兜底。

---

## 五、成本、速度、本机性能

### 5.1 Token 账（按当前「未启用 prompt cache」兜底估算）

单张 1280×720 JPEG ≈ 1.1~1.2k vision token（Anthropic `(w×h)/750`；OpenAI high-detail tiles 同量级）。

24 步任务的累计付费 input 组成：

| 组成 | 累计 | 说明 |
|---|---|---|
| 工具 schema（11 个） | 待实测 | 10 个自有工具加共享提问工具，每步重发；原 ~43k 估算需重算 |
| system 前缀（系统规则 + rules.md） | ~29k | 每步重发 |
| 文本历史（含截图占位） | ~36k | 每步增长 80~150 token |
| 尾部 2 张截图 | ~58k | 24 × 2.4k（**常数，不随步数增长**） |
| **合计** | **待实测重算** | 原 ~17 万按 10 个工具估算；增加提问工具及坐标元数据后需用真实 usage 校准 |

输出侧：rules.md 强制「中间步骤一句话、直接调工具，最终报告才展开」，24 步输出 ≈ 4k token（输出单价是输入的数倍，所以必须压）。

启用缓存后的收益（不改任何 Bot 代码）：前缀 + 文本历史命中 1 折，等效 → 6~8 万。

### 5.2 速度账

| 环节 | 耗时（估算） | 占比 |
|---|---|---|
| LLM 往返（首 token 1~3s + 输出 3~8s） | **4~11s/步** | >80% |
| 截图上传（~200KB base64） | 0.5~3s | — |
| 截屏 + 编码 | 0.2~0.4s | — |
| koffi `SendInput` | <1ms | 忽略 |

结论：**优化全部集中在减步数**——动作工具自带 `waitAfterMs`、`screenshot` 自带 `delayMs`、`keyboard_type` 支持 `enterAfter`、首步可并行 `list_windows + screenshot`。典型 12 步任务约 **1~2.5 分钟**。

### 5.3 本机性能

- 内存：常驻仅最近 2 张 base64（~400KB）；全屏 bitmap ~14MB 用完即释；
- CPU：缩放 + JPEG 编码每步 60~120ms（证据图与视觉图各编码一次）；
- 磁盘：证据 JPEG q80，2K 屏约 0.4~0.6MB/张、每任务 10~20MB；按 `screenshots/<runId>/` 组织。V1 不自动删除截图：任务卡和报告仍引用证据路径，按最近 10 个 run 清理会造成悬空引用，也可能误删正在运行的任务。后续须与 Bot 任务记录建立统一删除/导出策略后再加清理。

### 5.4 实测校准

以上为公式与经验估算。首跑后用三处真实数据校准并回写 rules.md 与本节：任务卡 token/耗时、`bot-runs/<runId>.trace.jsonl` 的 usage、token 用量页。

---

## 六、底层实现要点

### 6.1 截屏（`native/screen.ts`）

- `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: display.bounds.width × scaleFactor, height: … } })`，按 `display_id` 对应 `screen.getAllDisplays()`；
- 区域截图：先 `crop`（物理像素）再缩放；
- 视觉图：`resize({ width: maxWidth, quality: 'good' })` → `toJPEG(65)`；
- 证据图：原图 `toJPEG(80)` 落盘；
- 每张图在本任务内记录显示器布局签名、前台窗口标识、原图区域原点与尺寸、视觉图尺寸和动作序号，供鼠标工具换算和校验；屏幕布局改变后旧图不可用于点击；
- GDI 截屏**不含鼠标光标**：rules.md 提醒模型不要找光标；
- `desktopCapturer` 必须在主进程调用（runtime 本身在主进程，满足）。

### 6.2 键鼠（`native/input.ts`、`keys.ts`）

- koffi 声明 `INPUT` 结构（x64 下 40 字节）、`KEYBDINPUT` / `MOUSEINPUT` 联合，`SendInput(n, ptr, cbSize)`；
- 常量：`MOUSEEVENTF_MOVE 0x0001`、`LEFTDOWN/LEFTUP/RIGHTDOWN/RIGHTUP/MIDDLEDOWN/MIDDLEUP`、`WHEEL 0x0800`、`ABSOLUTE 0x8000`、`VIRTUALDESK 0x4000`；`KEYEVENTF_KEYUP 0x0002`、`UNICODE 0x0004`；
- `key_press` 的键名表：修饰键、方向键、`enter/tab/esc/backspace/delete/home/end/pageup/pagedown/space`、`f1~f12`、单字符字母数字与常用符号；
- 返回 `SendInput` 实际注入数；少于预期即报错（UIPI 拦截高权限窗口时的表现）。

### 6.3 窗口（`native/windows.ts`）

- `EnumWindows` 回调（koffi.proto）+ `IsWindowVisible` + `GetWindowTextW`；
- 矩形用 `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS=9)`，比 `GetWindowRect` 更贴近视觉边界；
- 进程名：`GetWindowThreadProcessId` → `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` → `QueryFullProcessImageNameW`（`PROCESS_QUERY_LIMITED_INFORMATION` 权限不足时该窗口进程名留空，不报错）；
- 聚焦：`IsIconic` → `ShowWindow(SW_RESTORE=9)`；前台锁挡住时 `AttachThreadInput` 到前台线程后再 `SetForegroundWindow`，仍失败则返回明确错误与建议（模型可提示用户手动点任务栏）。

### 6.4 串行队列（`native/queue.ts`）

工具调度器默认最多 4 路并行；模型可能一次发多个动作工具。**键鼠与截屏全部走同一条模块级 promise 链**，既保证顺序确定，也避免「截图截到动作中间态」。

### 6.5 依赖与打包

- `package.json` 新增 `koffi`；
- build 段加 `asarUnpack: ["node_modules/koffi/**"]`（含 `.node` 原生文件，asar 内 require 会失败）；
- `extraResources` 现有过滤器（`**/*.svg`、`**/*.md`）已覆盖新 Bot 的 `avatar.svg` / `rules.md`，无需改。

---

## 七、安全约束（规则、确认链路与可验证的代码边界）

- 只操作用户指明的目标应用；首次操作前必须 `focus_window` + `screenshot` 确认目标画面；
- 以下动作必须先用白名单内的 `ask_user_question` 明确询问并获得肯定答复：系统设置删除/卸载、关机重启、支付转账、发送消息/邮件、提交订单。回答缺失、否定或任务取消时停止；确认只针对提问中说明的具体动作，不泛化到后续步骤。现有 `ctx.askUser` 可承载提问；验收需覆盖提问、否定和取消。
- 截屏出现 UAC 提权框时停止并报告，不尝试点击「是」。安全桌面通常无法被普通桌面截图和输入访问，但不能把这一现象当作可验证的安全策略；若无法取得正常截图或前台窗口信息，也应停止。
- 键鼠工具能校验坐标、窗口、任务状态和取消信号，却无法可靠识别某次点击是否构成付款、发送或删除。上述敏感动作的识别与确认顺序依赖模型遵守规则；V1 不宣称代码能阻断所有误操作。若要代码级保证，需另设计受限动作范围或人工逐步审批。
- 只注入不监听：不装键盘/鼠标钩子、不读用户输入流；
- 截图可能含隐私：不逐字复述密码/验证码类内容，报告只引用截图路径；
- 每个工具入口及分段输入前检查 `ctx.signal?.throwIfAborted()`，等待使用可中止计时；取消后不启动新动作。已经送入系统的 `SendInput` 事件无法撤回，验收按这个边界判定。

---

## 八、Bot 定义与规范

```ts
definition: {
  id: 'ui-test', source: 'builtin',
  name: 'Probe', tag: 'UI 测试',
  aliases: ['测试', 'test', 'test bot'],
  description: '代替人手操作桌面应用做 UI 自动化测试：聚焦窗口、键鼠输入、截屏核对，产出测试结论与截图证据。',
  avatarBg: '#8B5CF6',
  tools: [/* 第三节 10 个自有工具 */, 'ask_user_question'],
  notifyAgent: true, maxSteps: 24, timeoutMs: 600_000,
}
```

`rules.md` 必含：工作循环（聚焦 → 截屏 → 决策 → 操作 → 确认）、坐标约定、三条成本纪律（中间步骤一句话 / 同一画面不重复截 / 需要回看就重截而非攒历史图）、安全约束、报告格式（结论 + 步骤 + 证据路径列表）、建议使用强 vision 模型。

---

## 九、改动清单

**新增**

- `src/main/agent-runtime/bots/ui-test/index.ts`
- `src/main/agent-runtime/bots/ui-test/tools.ts`
- `src/main/agent-runtime/bots/ui-test/native/{queue,screen,input,windows,keys}.ts`
- `src/main/agent-runtime/bots/ui-test/{rules.md,avatar.svg}`

**修改**

| 文件 | 改动 |
|---|---|
| `bots/index.ts` | 注册表加一项 |
| `tools/types.ts` | `ImageToolOutput` + 判别函数 |
| `bot/manager.ts` | 图片结果收集、tool 消息只存文本、tail 传递 |
| `llm/client.ts` | `streamComplete` 的 tail 注入（双格式）+ 重试路径 |
| `agent/runtime.ts` | `serializeToolResult` 返回 `text` |
| `package.json` | +koffi、asarUnpack |
| `AGENTS.md` | 新增 Bot 说明与 koffi/asarUnpack 坑 |
| `testing/bot.spec.ts` | 定义/白名单/别名用例 |
| `testing/trace.spec.ts` | 图片载荷脱敏用例 |

---

## 十、实施顺序

1. **技术验证（不改业务代码）**：koffi 加载 + `SendInput` 单步注入；`desktopCapturer` 在 dev 与打包下实测分辨率、DPI、区域裁剪与负坐标对应；用完整的 assistant 工具调用 → tool 结果 → 临时 user 图片附注请求分别验证 OpenAI 兼容与 Anthropic 链路、模型读图及任务语义。任一未通过时先解决协议或坐标问题，不进入依赖它的实现。
2. **native 层**：queue / screen / input / windows / keys，独立可测（坐标换算、键名表做确定性检查）。
3. **工具与 Bot 模块**：10 个工具、定义、rules.md、头像，注册进 `bots/index.ts`。
4. **视觉回传**：`ImageToolOutput` → manager → client tail 注入 → trace 脱敏验证。
5. **安全与证据策略**：接入 `ask_user_question`、验证否定与取消链路，证据随任务保留且 V1 不自动清理。
6. **文档与测试**：AGENTS.md、`test:bot` / `test:trace` 用例、全量 typecheck。

---

## 十一、验收

- `npm run typecheck`、`npm run test:bot`、`npm run test:trace` 通过；
- 人工验收（自动化 e2e 不收本 Bot：真实键鼠操作的是真桌面，`PARALLAX_TEST_HOME` 隔离不了）：
  1. `npm run dev` → `@Probe 打开记事本，输入 parallax-ui-test，保存到桌面，截屏确认内容后关闭`；
  2. 150% 缩放下，缩小后的全屏图与 `region` 图坐标均能正确换算点击；
  3. 多显示器含负坐标时目标屏截图正确，视觉图及虚拟屏越界坐标被拒绝；显示布局或目标窗口变化后旧截图被拒绝；
  4. 敏感动作的提问得到否定答复后不执行；任务中途取消后不启动新输入，已注入事件按第七节边界记录；
  5. `trace.jsonl`、Bot 过程文件、`messages.json` 中无 base64；证据目录按 run 组织，任务卡仍引用的路径存在；
  6. 双协议完整工具调用序列接受临时图片附注，模型可正确引用截图序号，且不会把附注当成新任务。
- 首跑后记录：每步耗时、累计 usage、截图张数，回写第五节与 rules.md。

---

## 十二、风险与待确认

| 风险 | 应对 |
|---|---|
| koffi 在 Electron 38 运行时的加载/ABI 兼容 | 第 1 步先做最小验证；失败则退到「预编译原生模块」或 PowerShell 兜底（仅作为最后手段） |
| `desktopCapturer` 在高 DPI / 多屏下的分辨率与 `display_id` 稳定性 | 第 1 步实测；不可靠时改 `getUserMedia` 帧捕获 |
| 各 OpenAI 兼容网关是否接受「tool 消息后追加 user 图片消息」 | 第 1 步用真实配置验证完整工具调用序列；失败则该配置停止视觉任务，待替代消息结构通过同一验证后再开放 |
| `SetForegroundWindow` 受前台锁限制 | AttachThreadInput + ALT 技巧重试，仍失败给出可操作错误 |
| 模型 vision 定位精度不足导致误点 | rules 引导「先 region 截屏放大关键区域」；报告标注不确定步骤；必要时引导用户换强 vision 模型 |
| 单条 trace 记录 4MB 安全阀 | 脱敏后单张图只留长度；已覆盖，补用例锁住 |

---

## 十三、V1 不做 / V2 方向

- **V1 不做**：区域智能裁剪、模板匹配找控件坐标、报告聚合页（当前 = 任务卡 + `screenshots/` 目录）、操作回放时间线、macOS 实现。
- **V2 首选：Windows UI Automation 控件树**——系统级控件名/类型/状态/精确坐标，纯文本、零 vision token、坐标精确，是「把屏幕转成文本给模型」的正确形态；届时作为**双通道**（UIA 树给精确坐标 + 截图给视觉确认），只需新增一个工具，现有结构不用改。
- **不采纳：另一模型转述截图（captioner / MCP 观察服务）**——转述层本身要付同样的 vision token，输出还多一层；坐标 grounding 误差 ±10~30px 会直接导致误点；「意外弹窗/toast/disabled 态」正是测试要抓的信号，摘要最易丢失；每步多一跳 LLM 往返与「减步提速」直接冲突。MCP 只解决工具生态接入，此处工具就在主进程内，无增量价值。

---

## 十四、实施记录（2026-11-20）

- 已新增 Probe 内置 Bot、10 个自有工具、共享提问工具白名单、Windows koffi 输入与窗口层、Electron 截屏、视觉图坐标换算、按任务保存证据图及图片请求尾部附注。
- 已验证 `npm run test:bot`、`npm run test:trace`、`npm run typecheck:testing`、`npm run build`；Windows 目录包完成，`@koromix/koffi-win32-x64` 的 `.node` 文件位于 `app.asar.unpacked`，Bot 规范与头像已进入 `resources/bots/ui-test/`。
- 真实桌面只读探针验证了窗口枚举、当前前台窗口聚焦、主屏截屏尺寸（本机 2560×1440，100% 缩放）及 `SendInput` 零事件 ABI；尚未在 150% 缩放、多显示器及真实键鼠输入下人工验收。
- 本地模拟 HTTP 响应验证了 OpenAI 图片附注与 400 重试路径、Anthropic `tool_result` 后图片块顺序和轨迹脱敏。真实模型请求探针被自动审批拒绝：它需要读取用户配置的 API key 并向外部端点发送请求；获得明确授权前不做这一项，也不填写真实 token/耗时校准值。
- 最后一次全量 `npm run typecheck` 受同时新增的 `bots/claude-code/tools.ts` 类型错误影响而失败；Probe 改动在该目录出现前已通过全量类型检查，之后的 Bot/轨迹确定性测试仍通过。
