# 唤出卡与全局热键

修改卡片窗口定位、紧凑/扩展高度、卡片内对话、输入坞或全局热键前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准。

## 定位

唤出卡是应用唯一的常驻主窗口，也是主 Agent 的唯一界面：

- 全应用主流程只保留一个常驻 `BrowserWindow`；文件关联的 Markdown/图片子应用仍按各自窗口打开。
- 卡片与完整界面共用同一份 `MenuApp`：`src/renderer/summon.html` + `entries/summon.ts` 挂载 `MenuApp.vue`，根节点 `data-card` 隐藏顶栏、左右栏、面板与欢迎页，只保留对话列和输入坞。
- 固定使用主 Agent 会话（实体 key `agent`）。主进程仍是会话唯一写者，卡片经 `chat` store 与 `agentClient` 收发，不自行落盘。
- 紧凑态只显示最后一轮（从最后一条用户/排队消息开始）；点输入坞右侧展开按钮后显示完整对话记录，再点收起。
- 联系人、项目、待办、成品、记忆、密码本、模型选择、性格选择、清空会话、设置入口本期只隐藏界面入口，组件与数据代码保留在 `MenuApp` 中。

## 窗口行为

窗口由 `src/main/windows/manager.ts` 的 `createSummonWindow` / `showSummon` / `hideSummon` / `toggleSummon` / `resizeSummon` / `setSummonExpanded` 管理：

- 透明无边框、`alwaysOnTop('pop-up-menu')`、`skipTaskbar`、不可缩放/最小化/最大化。
- 几何：卡片宽为当前显示器工作区宽度的 40%（`SUMMON_WIDTH_RATIO`，窄屏最小 `SUMMON_MIN_CARD_WIDTH`），窗口宽度另加左右留白；底边距工作区 `SUMMON_BOTTOM_OFFSET`。
- 紧凑态：卡片自然高度由渲染层测量后经 `summon:resize` 上报，主进程钳制到工作区高度的 55%（`SUMMON_COMPACT_MAX_RATIO`）；超过上限时卡片内部滚动。
- 扩展态：窗口高度 = 工作区高度 - 顶部 `SUMMON_EXPANDED_TOP_OFFSET` - 底部 `SUMMON_BOTTOM_OFFSET`，宽度不变；主进程忽略此时的 `summon:resize`。
- 主进程分别记忆紧凑态高度与扩展标志；每次唤起固定回到紧凑态，并下发 `summon:reset` 与 `summon:metrics`。
- 卡片出现时锁定所在显示器的工作区，展开/收起不会跟着鼠标跨屏。
- 紧凑态失焦后延迟 120ms 收起；DevTools 打开时不收起；流式回答或等待提问期间渲染层调用 `summon:keep-on-blur(true)` 保持可见。扩展态失焦不自动收起。
- 关闭事件只隐藏，不销毁；应用启动时预创建，``Ctrl+` `` 唤起无需等渲染进程启动。测试模式不预创建。

## 输入与交互

| 操作 | 行为 |
|---|---|
| `Enter` | 发送；命令面板可见时确认命令；输入法组字中的 Enter 不拦截 |
| `Shift+Enter` | 换行 |
| `Esc` | 保留 `MenuApp` 级联：命令面板 → 模型浮层 → 性格菜单 → 待办目标 → 提问 → 取消当前回合；不收起、不隐藏卡片 |
| 展开/收起按钮 | 紧凑态与扩展态切换；扩展态会保存滚动位置，再次展开时恢复 |
| 停止按钮 | 取消主 Agent 当前回合 |
| ``Ctrl+` `` | 卡片可见且聚焦时隐藏，否则在鼠标所在显示器底部居中唤起并聚焦 |
| `Shift+Ctrl+V` | 读取剪贴板附件，唤起卡片并推给输入框 |
| 失焦 | 紧凑态自动收起；扩展态保持 |
| Agent 提问 | 提问卡直接在卡片内回答 |

## 源码

| 位置 | 职责 |
|---|---|
| `src/renderer/summon.html` | 卡片 HTML 入口，无启动动画 |
| `src/renderer/src/entries/summon.ts` | 读主题后挂载 `MenuApp` |
| `src/renderer/src/windows/menu/MenuApp.vue` | 卡片态根节点、展开/收起、高度测量、失焦豁免、强制主 Agent 会话 |
| `src/renderer/src/windows/menu/styles/menu-card.css` | `data-card` 下的外壳隐藏与卡片外观 |
| `src/renderer/src/windows/menu/components/MessageList.vue` | `roundOnly` 只保留最后一轮；扩展态滚动位置保存/恢复 |
| `src/shared/summon.ts` | 主进程定位与渲染层测量共用的尺寸常量、`SummonMetrics` |
| `src/main/services/shortcuts.ts` | ``Ctrl+` `` 与 `Shift+Ctrl+V`；注册失败只记警告 |
| `src/shared/channels.ts` | `summon:resize` / `summon:hide` / `summon:set-expanded` / `summon:keep-on-blur` / `summon:focus-input` / `summon:metrics` / `summon:reset` / `summon:get-metrics` |

主窗入口 `src/renderer/menu.html` 与 `entries/menu.ts` 已删除；`MenuApp` 及其组件仍保留，供卡片复用。
