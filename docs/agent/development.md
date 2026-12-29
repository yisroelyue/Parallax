# 开发链路、命令与常见问题

新增 IPC、窗口或工具，运行开发／构建／打包命令，或排查环境问题前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 常见任务链路

- 应用统一关闭拼写检查：`main/index.ts` 在 `session-created` 时调用 `session.setSpellCheckerEnabled(false)`，覆盖卡片窗口、子应用与新建分区会话；新增窗口无需逐个输入框配置。

**加 IPC 通道**：`shared/channels.ts` 加常量 → `main/ipc/index.ts` 注册 `ipcMain.handle`（推送用 `webContents.send`）→ `preload/index.ts` 的 `api` 加方法（同步更新 `shared/types.ts` 的 `ParallaxApi`）→ 渲染层 `window.parallax.xxx` 调用。

**加窗口**：`electron.vite.config.ts` 的 renderer `rollupOptions.input` 加入口 → `src/renderer/*.html` → `src/renderer/src/entries/*.ts` + `windows/*.vue` → `main/windows/manager.ts` 加创建逻辑。

资料卡 `sidePanel` 沿用独立 HTML 入口与 entry（`sidePanel.html` + `entries/sidePanel.ts` + `windows/side-panel/`），但作为对话窗口内的 `WebContentsView` 子视图挂载，不单独创建 `BrowserWindow`：展开时只向附着侧加宽同一窗口，对话卡按状态里的 `cardWidth` 固定宽度并贴靠远离资料卡的一侧，位置不变且不随窗口 resize 重排，拖动由同一原生窗口天然同步。由 `side-panel:*` IPC 控制展开状态与左右切换，左右侧保存在 `setting/side_panel.json`（默认右侧），窗口加宽方向与子视图几何在 `manager.ts` 按展开状态、附着侧与对话卡基准几何计算。

**加 Agent 工具**：`agent-runtime/tools/xxx-tools.ts` 导出 `registerXxxTools(registry)`（参数 schema 内联在 register 里）→ `core.ts` 注册。写文件的工具使用 `ToolContext.undo` 钩子（供 `/rollback`）；文件路径使用绝对路径。低频工具标 `lazy: true` 并给一句 `summary`：默认不进请求的 `tools` 数组，只在 system 前缀的工具索引里出现，模型调用 `load_tools` 激活后本会话可用（Bot 作用域不启用 lazy，白名单内全量注入）。

**加子应用**：建目录 + `registry.ts` 加一行即可，不改 index.ts / preload；完整规范见 [子应用开发规范](./apps.md)。

## 命令

桌面通知窗口遵循独立 HTML、entry、BrowserWindow 结构；新增入口为 `notification.html`，渲染构建配置在 `electron.vite.config.ts`，通知数据和已读队列由主进程 `services/notifications.ts` 管理。

通知正文窗口同样使用独立入口 `notificationContent.html` 与 `entries/notificationContent.ts`，主进程通过 `notification:content` 按请求窗口提供正文快照；交互见[桌面消息通知](./ui.md#桌面消息通知)。

桌面自动化另有隐藏采集页 `capture.html` + `entries/capture.ts` + `services/desktop-capture.ts`，不算常规界面窗口：由 `agent-runtime/tools/desktop/native/stream.ts` 按需创建与销毁，负责桌面视频流、帧差与取图，见[桌面与浏览器自动化](./automation.md)。

```powershell
npm install                 # 安装全部依赖（含 unpdf）
npm run dev                 # 开发
npm run typecheck           # tsc + vue-tsc（node + web 两段，基础验证手段）
npm run build               # electron-vite 构建
npm run generate:logo       # 从统一 SVG 轮廓与主题配色导出 SVG/PNG/ICO
npm run dist:win            # 打包 Windows 安装包（NSIS）
npm run t -- "消息" ...     # 即席测试（不写用例；参数见 testing/README.md）
npm run mem -- [关键词|选项] # 手动查记忆库（只读；别名 scripts/query-memory.mjs，参数见 --help）
npm run test:e2e            # 全量自动化测试（先 build 再跑；LLM 凭据读用户配置文件，零配置，见 testing.md）
npm run test:e2e:nobuild    # 复用上次 out/ 产物直接跑（单用例迭代时用）
npm run typecheck:testing   # testing/ 测试装备的类型检查
npm run test:session        # 会话目录、清空换目录、写入守卫的确定性检查
npm run test:bot            # Bot 定义、加载、会话执行与工具权限的确定性检查
npm run test:trace          # 请求报文确定性检查（脱敏/内联省略/单条 4MB/错误合并/换会话后文件）
```

## 坑

- 对话卡在启动时隐藏预加载，开发模式默认显示。窗口无边框，可拖动，失焦保持可见；卡片几何尺寸一律以 `windows/manager.ts` 与 `shared/summon.ts` 为准，见 [唤出卡](./summon.md)。
- 全局热键见 `main/services/shortcuts.ts`：``Ctrl+` `` 显示／隐藏对话卡、``Win+` `` 切换资料卡展开与收起、`Shift+Ctrl+V` 剪贴板取附件。注意这些按键是系统级注册，按下时前台应用收不到对应组合键。资料卡的键盘切页规则见[唤出卡文档](./summon.md#资料卡)。
- Windows 构建坑：DSH 沙箱的「工作区内修改」会把项目目录标成 Low integrity，`node_modules` 里的 `esbuild.exe` 之后在沙箱外运行时删不掉 `%TEMP%\esbuild-*`，报 `[vite:esbuild-transpile] remove ... Access is denied`。修复：`icacls "<项目根>" /setintegritylevel (OI)(CI)Medium /T`，再清理残留的 `%TEMP%\esbuild-*`；之后避免在沙箱里重装依赖，否则 node_modules 会被重新标低。

- dev 期测不了文件关联（无 exe、无安装器写注册表）：用 `npm run dev -- C:\xxx.md` 模拟启动意图（`--` 后参数转发给 electron），关联行为留到安装包验证。
- **重启恢复边界**：主 Agent 重启新开会话；Task 重读持久记录与当前会话指针，恢复为空闲，不自动重跑。详见 [Task 与一次性执行](./sessions.md#task-与一次性执行)。
- **流式中禁止切换实体**：`chat.switchEntity` 在有流式回复时直接拒绝并提示先等待或点停止；切换先加载目标实体快照，成功后一次切换视图，再丢弃离开实体的本地草稿、提问卡与排队文本，详见 [主界面布局与交互](./ui.md)。
- **任务忙时消息排队**：同一 Task 的直聊与委托串行，上一个回合结束才落盘并执行；不同 Task 独立，全局排队上限 50，重启后不恢复内存队列。

测试隔离、执行策略和迭代契约见 [自动化测试文档](./testing.md)；测试 CLI 参数见 [testing/README.md](../../testing/README.md)。
