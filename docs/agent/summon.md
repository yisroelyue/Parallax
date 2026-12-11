# 唤出卡与全局热键

修改卡片窗口定位、消息卡/对话卡高度、卡片内对话、输入坞或全局热键前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准。

## 定位

唤出卡是应用唯一的常驻主窗口，也是主 Agent 的唯一界面：

- 全应用主流程只保留一个常驻 `BrowserWindow`；文件关联的 Markdown/图片子应用仍按各自窗口打开。
- 卡片与完整界面共用同一份 `MenuApp`：`src/renderer/summon.html` + `entries/summon.ts` 挂载 `MenuApp.vue`，根节点 `data-card` 隐藏顶栏、左右栏、面板与欢迎页，只保留对话列和输入坞。
- 固定使用主 Agent 会话（实体 key `agent`）。主进程仍是会话唯一写者，卡片经 `chat` store 与 `agentClient` 收发，不自行落盘。
- 消息卡是单消息视图：用户消息与排队消息只在对话卡查看；等待 Agent 回复时显示头像与跳动圆点，收到正文或工具内容后只展示当前 Agent 消息。消息区常规高度为 234px，矮屏按工作区上限收缩并给输入区预留空间；消息只保留头像与正文，不显示 Parallax、Bot 标签、状态点、时间行。最新 Agent 消息结束或更新后最多展示 2 分钟，等待与流式输出期间不计时；超时或没有可展示内容时隐藏消息区，只保留输入坞。输入框下方左侧操作行的按钮可随时打开对话卡；对话卡右上角的按钮返回消息卡。
- 对话卡仅展示对话。待办、记忆、成品、密码本、设置与当前任务详情由独立资料窗口承载；输入坞底部各有一个对应按钮，按按钮直接打开指定页面。联系人、项目等完整界面入口仍保留代码。

## 资料窗口

`sidePanel` 是独立无系统标题栏的 `BrowserWindow`，入口为 `src/renderer/sidePanel.html` 与 `entries/sidePanel.ts`，页面在 `windows/side-panel/`。窗口按唤出卡所在显示器的工作区定位，默认靠左并距工作区左边缘 20px，宽为工作区 20%（最小 280px）、高为 90%，垂直居中；设置「资料窗口位置」可改为贴右，保存后立即重新定位。打开资料窗口时唤出卡保持显示；焦点在资料窗口时消息卡不收起，焦点离开两窗后仍按 120ms 规则收起。关闭资料窗口销毁页面并锁定密码本，下次打开重新创建。资料窗口不参与消息卡／对话卡切换，也不因失焦自动隐藏。

资料窗口不设顶部状态栏或导航栏，显示哪个页面由唤出卡底部按钮决定；非设置页右下角可关闭窗口，Esc 也可关闭。当前任务页读取主 Agent 会话快照与最近日志；待办编辑页承担待办详情。页面复用已有主进程 IPC 和业务组件，不另建存储。

## 窗口行为

窗口由 `src/main/windows/manager.ts` 的 `createSummonWindow` / `showSummon` / `hideSummon` / `toggleSummon` / `resizeSummon` / `setSummonExpanded` 管理：

- 透明无边框、`alwaysOnTop('pop-up-menu')`、`skipTaskbar`、不可缩放/最小化/最大化。
- 几何：卡片宽为当前显示器工作区宽度的 40%（`SUMMON_WIDTH_RATIO`，窄屏最小 `SUMMON_MIN_CARD_WIDTH`），窗口宽度另加左右留白；底边距工作区 `SUMMON_BOTTOM_OFFSET`。
- 消息卡：卡片自然高度由渲染层测量后经 `summon:resize` 上报，主进程钳制到工作区高度的 55%（`SUMMON_COMPACT_MAX_RATIO`）；超过上限时卡片内部滚动。
- 对话卡：窗口高度 = 工作区高度 - 顶部 `SUMMON_EXPANDED_TOP_OFFSET` - 底部 `SUMMON_BOTTOM_OFFSET`，宽度不变；主进程忽略此时的 `summon:resize`。
- 主进程分别记忆消息卡高度与对话卡标志；每次唤起固定回到消息卡，并下发 `summon:reset` 与 `summon:metrics`。
- 卡片出现时锁定所在显示器的工作区，展开/收起不会跟着鼠标跨屏。
- 消息卡失焦后延迟 120ms 收起；DevTools 打开时不收起；流式回答或等待提问期间渲染层调用 `summon:keep-on-blur(true)` 保持可见。对话卡失焦不自动收起。
- 热键收起时把焦点还回唤起前的应用（失焦自动收起不抢焦点）；主进程用 `foregroundHandle` / `focusHandle` 记录与恢复前台窗口。
- 关闭事件只隐藏，不销毁；应用启动时预创建，``Ctrl+` `` 唤起无需等渲染进程启动。测试模式不预创建。
- 唤起时先把窗口设为透明再 `show()`，32ms 后恢复不透明，遮住透明窗口首帧合成；渲染层上报的高度与当前几何一致时跳过 `setBounds`，避免重复 resize 闪烁。

## 输入与交互

消息卡的输入区与消息区共用卡片表面，不再叠加独立的输入框背景、描边或阴影；两者之间用轻分隔线区分。默认输入高度先提高 50%，再增加 50px，输入内容增多时沿用自动增高逻辑；底部操作行高 28px，左侧预留可扩展的卡片按钮组，当前只有打开对话卡按钮，发送按钮靠右。消息卡有消息时消息区常规高度为 234px，矮屏会为输入区让出空间；Agent 头像固定在消息区左上角，正文可在固定区域内滚动。消息从顶部开始展示，流式文本、工具内容或 Markdown 撑高时不自动滚动，由用户自行滚动；不显示「回到底部」按钮，该按钮只在对话卡出现。

| 操作 | 行为 |
|---|---|
| `Enter` | 发送；命令面板可见时确认命令；输入法组字中的 Enter 不拦截 |
| `Shift+Enter` | 换行 |
| `Esc` | 保留 `MenuApp` 级联：命令面板 → 模型浮层 → 性格菜单 → 待办目标 → 提问 → 取消当前回合；不收起、不隐藏卡片 |
| 输入区左侧打开按钮／对话卡右上角收起按钮 | 消息卡与对话卡切换；对话卡会保存滚动位置，再次展开时恢复 |
| 停止按钮 | 取消主 Agent 当前回合 |
| ``Ctrl+` `` | 卡片可见就隐藏并把焦点还回原应用；隐藏时才在鼠标所在显示器底部居中唤起并聚焦 |
| `Shift+Ctrl+V` | 读取剪贴板附件，唤起卡片并推给输入框 |
| 失焦 | 消息卡自动收起；对话卡保持 |
| Agent 提问 | 提问卡直接在卡片内回答 |

## 源码

| 位置 | 职责 |
|---|---|
| `src/renderer/summon.html` | 卡片 HTML 入口，无启动动画 |
| `src/renderer/src/entries/summon.ts` | 读主题后挂载 `MenuApp` |
| `src/renderer/src/windows/menu/MenuApp.vue` | 卡片态根节点、消息卡单条消息选择、展开/收起、高度测量、失焦豁免、强制主 Agent 会话 |
| `src/renderer/src/windows/menu/styles/menu-card.css` | `data-card` 下的外壳隐藏与卡片外观 |
| `src/renderer/src/windows/menu/components/CompactMessage.vue` | 消息卡等待动画与单条 Agent 消息：固定高度、头像与手动滚动的正文 |
| `src/renderer/src/windows/menu/components/MessageList.vue` | 对话卡完整记录，`KeepAlive` 缓存滚动位置 |
| `src/shared/summon.ts` | 主进程定位与渲染层测量共用的尺寸常量、`SummonMetrics` |
| `src/main/services/shortcuts.ts` | ``Ctrl+` `` 与 `Shift+Ctrl+V`；注册失败只记警告 |
| `src/shared/channels.ts` | `summon:resize` / `summon:hide` / `summon:set-expanded` / `summon:keep-on-blur` / `summon:focus-input` / `summon:metrics` / `summon:reset` / `summon:get-metrics` |

主窗入口 `src/renderer/menu.html` 与 `entries/menu.ts` 已删除；`MenuApp` 及其组件仍保留，供卡片复用。
