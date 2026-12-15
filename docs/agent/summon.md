# 唤出卡与全局热键

修改卡片窗口定位、消息卡/对话卡高度、卡片内对话、输入坞或全局热键前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准。

## 定位

唤出卡是应用唯一的常驻主窗口，也是主 Agent 的唯一界面：

- 全应用主流程只保留一个常驻 `BrowserWindow`；文件关联的 Markdown/图片子应用仍按各自窗口打开。
- 卡片与完整界面共用同一份 `MenuApp`：`src/renderer/summon.html` + `entries/summon.ts` 挂载 `MenuApp.vue`，根节点 `data-card` 隐藏顶栏、左右栏、面板与完整界面的旧欢迎页，只保留对话列和输入坞；对话卡空态使用独立的 `CardWelcome`。
- 默认使用主 Agent 会话，也可打开具体 Task 继续独立对话，对话卡提供「返回主对话」。一次性结果走独立展示态，收尾切为消息卡；隐藏后丢弃。主进程仍是会话唯一写者，卡片经 `chat` store 与 `agentClient` 收发，不自行落盘。任务契约见 [会话文档](./sessions.md#task-与一次性执行)。
- 消息卡是单消息视图：用户消息与排队消息只在对话卡查看；等待 Agent 回复时显示头像与跳动圆点，收到正文或工具内容后只展示当前 Agent 消息。消息区随内容自然增高，正文最高 234px，超出后内部滚动；矮屏按工作区上限及输入卡实际高度收缩；消息只保留头像与正文，不显示 Parallax、Bot 标签、状态点、时间行。消息不再按两分钟自动清理；窗口隐藏时立即清掉当前消息展示，再次唤出不恢复这条旧消息，后续新回复正常显示。清理仅影响消息卡展示，对话卡的会话记录保留；没有可展示内容时只保留输入坞。输入框下方左侧操作行的按钮可随时打开对话卡；对话卡右上角的按钮返回消息卡。
- 主 Agent 的对话卡空会话显示欢迎页：统一 Logo、标题「从一件小事开始」，依次介绍记忆、待办、多任务与子应用；子应用使用通用能力描述。点击能力行在该行下方展开功能详情，再次点击收起；同一时刻只展开一项，不修改输入框内容。Bot Task 清空后仍停留在该任务，空对话卡加载该 Bot 的 `welcome.vue`，未提供或加载失败时显示 Bot 名称与描述，不显示主 Agent 欢迎页；有消息、回复草稿或正在执行时显示完整对话。欢迎内容轻微淡入上移，尊重系统减少动态效果设置，矮屏在欢迎区内部滚动。待办、记忆、成品、密码本、设置与当前任务详情由独立资料窗口承载；鼠标移至设置所选侧的屏幕边缘自动显示资料窗口，页面由窗口侧边导航切换。联系人、项目等完整界面入口仍保留代码。

## 资料窗口

资料窗口设置 `skipTaskbar: true`，与唤出卡一致，不显示任务栏图标。

`sidePanel` 是独立无系统标题栏的 `BrowserWindow`，入口为 `src/renderer/sidePanel.html` 与 `entries/sidePanel.ts`，页面在 `windows/side-panel/`。窗口无系统边框，启动时预加载并保持隐藏；鼠标移至所在显示器工作区的选定侧边缘 4px 内时自动显示，默认靠左，设置「资料窗口位置」可改为靠右；窗口贴齐所在侧的工作区边缘，宽为工作区 20%（最小 280px）再加 44px 导航栏宽度，总宽不超过工作区，高度占满工作区，内容四周留 12px 内边距。鼠标进入窗口后离开便立即隐藏。悬停显示不抢焦点；焦点在资料窗口时消息卡不收起，焦点离开两窗后仍按 120ms 规则收起。隐藏时保留当前页面并锁定密码本，下次显示继续打开上次页面；密码本隐藏时卸载以清除明文，再次显示需重新解锁。

资料窗口的图标导航顶部依次为随主题变化的应用 Logo、深浅主题快捷切换按钮，再以与底部相同的分割线隔开任务、待办、记忆、成品、密码本；主题切换复用既有偏好保存接口。底部自下而上固定为设置、查看用量、Markdown 查看器、图片应用。用量复用 `UsageDialog` 的内嵌模式，图表单列排列并在内容区滚动；两个子应用沿用各自的启动 IPC 打开独立窗口，成功后记录最近使用。窗口靠左时导航在左侧，窗口靠右时导航在右侧，按钮无文字和原生 `title` 提示。Esc 可关闭。任务页读取持久任务列表，可打开继续对话或确认删除；待办编辑页承担待办详情。任务页经 `tasks:*` IPC 复用主进程的 Task 存储，其余页面沿用各自业务接口。

## 窗口行为

窗口由 `src/main/windows/manager.ts` 的 `createSummonWindow` / `showSummon` / `hideSummon` / `toggleSummon` / `resizeSummon` / `setSummonExpanded` 管理：

- 透明无边框、`alwaysOnTop('pop-up-menu')`、`skipTaskbar`、不可缩放/最小化/最大化。
- 几何：卡片宽为当前显示器工作区宽度的 35%（`SUMMON_WIDTH_RATIO`，窄屏最小 `SUMMON_MIN_CARD_WIDTH`），窗口宽度另加左右留白；底边距工作区 `SUMMON_BOTTOM_OFFSET`。
- 消息卡：卡片自然高度由渲染层测量后经 `summon:resize` 上报，主进程钳制到工作区高度的 55%（`SUMMON_COMPACT_MAX_RATIO`）；超过上限时卡片内部滚动。
- 对话卡：窗口高度 = 工作区高度 - 顶部 `SUMMON_EXPANDED_TOP_OFFSET` - 底部 `SUMMON_BOTTOM_OFFSET`，宽度不变；主进程忽略此时的 `summon:resize`。
- 主进程分别记忆消息卡高度与对话卡标志；每次唤起固定回到消息卡，并下发 `summon:reset` 与 `summon:metrics`。
- 卡片出现时锁定所在显示器的工作区，展开/收起不会跟着鼠标跨屏。
- 消息卡与对话卡失焦后均延迟 120ms 隐藏，并与热键收起共用 `hideSummon()` 清掉当前消息展示；DevTools 打开或资料窗口聚焦时不隐藏；流式工作期间渲染层调用 `summon:keep-on-blur(true)` 保持可见，等待提问时允许隐藏。
- 热键收起时把焦点还回唤起前的应用（失焦自动收起不抢焦点）；主进程用 `foregroundHandle` / `focusHandle` 记录与恢复前台窗口。
- 关闭事件只隐藏，不销毁；应用启动时预创建，``Ctrl+` `` 唤起无需等渲染进程启动。测试模式不预创建。
- 唤起时先把窗口设为透明再 `show()`，32ms 后恢复不透明，遮住透明窗口首帧合成；渲染层上报的高度与当前几何一致时跳过 `setBounds`，避免重复 resize 闪烁。

## 输入与交互

消息卡、对话卡与等待回复状态的主 Agent 头像共用 `components/AgentAvatar.vue`：36px 位置内展示项目统一的双层视差 Logo，不带底板或描边。组件引用 `assets/logo.svg` 并通过 `.parallax-logo` 随主题切换，与应用导航共用资源；Logo 维护与导出见[主界面文档](./ui.md)。Bot 与用户头像保持各自的显示逻辑。

命令与 Bot 提示框、提问卡独立显示在输入卡上方，与输入卡间隔 12px；提示框、提问卡和输入卡一起参与窗口高度测量，展开时不增加输入卡内部高度。

消息卡、对话卡使用不透明主题背景 `--summon-card-bg`，输入卡使用 `--summon-composer-bg`，与资料窗口导航栏共用 `--agent-frame-bg` 的灰色背景；浅色消息卡、对话卡仍使用 `--agent-raised`。不使用背景模糊；卡片之间及窗口外侧的留白保持透明。

输入卡独立使用 `tokens.css` 的 `--summon-composer-line` 与 `--shadow-summon-composer`，通过细描边、顶部内高光、贴边小投影与向下扩散的大投影体现其浮于桌面应用之上的层级；深浅主题分别配色。窗口透明留白由 `shared/summon.ts` 的 `SUMMON_PADDING_X/Y` 统一维护，为投影预留空间，消息卡仍沿用原有阴影。

卡片模式的 `.main-column` 必须覆盖完整界面的 `overflow: hidden` 为 `visible`，否则消息卡与输入卡外投影会被父容器裁掉。透明的 `.menu-frame` 关闭完整界面遗留的背景模糊，正文裁剪与滚动由卡片内的消息容器负责。

主题保存后主进程通过 `prefs:menu-theme-changed` 广播；唤出卡与资料窗口共用 `services/menu-theme.ts` 初始化和订阅，实时更新根节点 `data-theme`，因此从资料窗口快捷切换或设置保存主题都会同步更新输入卡、消息卡和对话卡。初始化时先订阅再读取，旧读取结果不覆盖期间收到的新主题。

消息／对话区与输入框是两个独立卡片，各自使用主题背景、描边、圆角与阴影，中间间距为 12px；消息卡没有消息时只显示输入卡，展开为空对话卡时显示欢迎页。默认输入高度先提高 50%，再增加 50px，输入内容增多时沿用自动增高逻辑；底部操作行高 28px，左侧为展开／收起、清空当前会话与主 Agent 性格按钮，发送按钮靠右。性格按钮复用已有三种预设及偏好保存接口，选择面板显示在输入卡上方并参与卡片高度测量。查看上下文使用 IconCreditCard，位于展开后的对话卡底部；弹窗限制在对话卡内部，不覆盖输入框，收起对话卡时一并关闭。收起按钮仍位于对话卡右上方。消息区按内容自然增高，正文最高 234px，超出后内部滚动；矮屏根据输入卡实际高度为其预留空间。Agent 头像固定在消息区左上角。消息从顶部开始展示，流式文本、工具内容或 Markdown 撑高时不自动滚动，由用户自行滚动；不显示「回到底部」按钮，该按钮只在对话卡出现。

| 操作 | 行为 |
|---|---|
| `Enter` | 发送；提示面板可见时确认命令或插入 `@Bot名称 `；输入法组字中的 Enter 不拦截 |
| `Shift+Enter` | 换行 |
| `Esc` | 保留 `MenuApp` 级联：命令面板 → 模型浮层 → 性格菜单 → 待办目标 → 提问 → 取消当前回合；不收起、不隐藏卡片 |
| 输入区左侧对话按钮／对话卡右上角收起按钮 | 左侧对话按钮始终显示，点击展开、再次点击收起；右上角按钮也可收起。对话卡会保存滚动位置，再次展开时恢复 |
| 停止按钮 | 取消主 Agent 当前回合 |
| ``Ctrl+` `` | 卡片可见就隐藏并把焦点还回原应用；隐藏时才在鼠标所在显示器底部居中唤起并聚焦 |
| `Shift+Ctrl+V` | 读取剪贴板附件，唤起卡片并推给输入框 |
| 失焦 | 消息卡与对话卡均自动隐藏；流式工作中、DevTools 打开或资料窗口聚焦时豁免，等待提问时可隐藏 |
| Agent 提问 | 提问卡独立显示在输入卡上方，直接在卡片内回答 |

## 源码

| 位置 | 职责 |
|---|---|
| `src/renderer/summon.html` | 卡片 HTML 入口，无启动动画 |
| `src/renderer/src/entries/summon.ts` | 读主题后挂载 `MenuApp` |
| `src/renderer/src/windows/menu/MenuApp.vue` | 卡片态根节点、消息卡单条消息选择、Task 对话切换、展开/收起、高度测量、失焦豁免 |
| `src/renderer/src/windows/menu/styles/menu-card.css` | `data-card` 下的外壳隐藏与卡片外观 |
| `src/renderer/src/windows/menu/components/CompactMessage.vue` | 消息卡等待动画与单条 Agent 消息：自然高度、234px 正文上限、头像与手动滚动 |
| `src/renderer/src/windows/menu/components/MessageList.vue` | 对话卡完整记录，`KeepAlive` 缓存滚动位置 |
| `src/renderer/src/windows/menu/components/CardWelcome.vue` | 对话卡空态欢迎页、能力介绍、行内详情展开与入场效果 |
| `src/shared/summon.ts` | 主进程定位与渲染层测量共用的尺寸常量、`SummonMetrics` |
| `src/main/services/shortcuts.ts` | ``Ctrl+` `` 与 `Shift+Ctrl+V`；注册失败只记警告 |
| `src/shared/channels.ts` | `summon:resize` / `summon:hide` / `summon:set-expanded` / `summon:keep-on-blur` / `summon:focus-input` / `summon:metrics` / `summon:reset` / `summon:get-metrics` |

主窗入口 `src/renderer/menu.html` 与 `entries/menu.ts` 已删除；`MenuApp` 及其组件仍保留，供卡片复用。
