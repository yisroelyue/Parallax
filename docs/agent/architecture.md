# 项目结构与功能范围

定位源码入口、目录职责或现有功能前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 目录

只列目录与关键文件，未列出的用 Glob 找，不要指望本清单穷举。

```
src/
├─ main/                    # 主进程
│  ├─ index.ts              # 入口：单实例、应用启动调度、窗口预创建、runtime 启动
│  ├─ apps/                 # 子应用架构：types.ts（AppModule 契约 + invoke 白名单注入）、
│  │                        #   registry.ts（注册表，加应用的唯一改动点）、viewer/
│  ├─ ipc/index.ts          # 所有 ipcMain.handle 注册（全局通道，apps 各自注册自己的）
│  ├─ services/             # 面板业务：settings、bots、vault、todos、artifacts、projects、
│  │                        #   undo、preferences、shortcuts、logs、models、attachments、
│  │                        #   browser-host、agent-host（内嵌 runtime 宿主）
│  ├─ storage/              # paths（~/.parallax 路径常量，测试模式经 PARALLAX_TEST_HOME 隔离）、json-store、
│  │                        #   session-store（会话目录与当前会话内存指针，串行原子写）、
│  │                        #   time、token-usage（token 用量记账）
│  ├─ agent-runtime/        # Agent 核心（结构见 [运行时文档](./runtime.md)，含 session-log 与会话协调器）
│  ├─ testing/              # 测试桥（旁路，仅 --parallax-test-mode 加载）：mode.ts（检测/隔离）、
│  │                        #   bridge.ts（stdio JSONL 控制通道，转发到既有 service）
│  └─ windows/manager.ts    # BrowserWindow 创建、几何、失焦隐藏（apps 窗口不走这里）
├─ preload/index.ts         # contextBridge 暴露 window.parallax，结构见 ParallaxApi（shared/types）
├─ shared/                  # 主/渲染共用：channels（IPC 通道名集中定义）、types（AppSettings、
│  │                        #   ApiProfile、ParallaxApi 等）、agent-protocol、bot-protocol、session（实体 key
│  │                        #   与会话快照/日志类型）、chat（消息落盘编解码）、attachments、platform（平台预设）、
│  │                        #   project-protocol（项目与项目选择）、testing-protocol（测试控制协议）
└─ renderer/
   ├─ menu.html                # 全局唯一 HTML 入口（app-center/about/note 占位窗已删）
   └─ src/
      ├─ entries/*.ts       # 各窗口入口
      ├─ apps/*/            # 子应用入口（index.html + main.ts + App.vue…），
      │                     #   electron.vite.config.ts 自动扫描进构建，输出保持目录结构
      ├─ services/          # agent-client（渲染层 Agent 客户端，IPC 流式）、markdown、
      │                     #   todos、palette-filter、attachments
      ├─ components/        # MarkdownView
      ├─ windows/           # 各窗口根组件；menu/ 下：chat.ts（按实体隔离的会话 store）、commands.ts、
      │                     #   panel.ts、tool-display.ts、components/（消息气泡、工具步骤、提问卡、
      │                     #   附件条、会话详情、右栏 ContactPanel/ProjectPanel、抽屉等）、
      │                     #   pages/（Todo/Memory/Settings 已实现，Knowledge 占位）
      └─ styles/            # tokens.css（主题变量）、base.css、markdown.css
assets/                     # 字体、图标、SVG（打包进安装包）
```

## 功能范围

已实现：聊天主窗（**单视图 + 联系人切换**，消息流、Markdown + mermaid、工具步骤、提问卡、输入坞「查看上下文 / 查看轨迹 / 会话日志」共用的会话详情弹窗（Agent 与 Bot 均提供上下文 / 轨迹 / 日志三个页签，默认上下文）、/ 命令、流式排队、↑↓ 输入历史、清空并新开会话、`/retry`、`/compact`、`/status`）、联系人与真实会话状态（Agent、Bot；点击切换实体）、日志面板（读当前实体 `logs.jsonl`，运行中实时追加）、Bot 独立会话（联系人直聊；主 Agent 用 `delegate_to_bot` 委托，结果写 Bot 会话并给主对话一条应用通知，可用 `read_bot_session` 查看；`notify_agent` 运行中上报）、桌面与浏览器工具（保留独立实现，本版暂不提供给 Bot 和 Agent；详见[自动化文档](./automation.md)）、用户 Bot（`~/.parallax/bots/<id>/` 协议目录，`bot.json` + `tools.js` 自有工具由主进程加载；联系人列表显示加载失败标记）、会话存储与记忆（行为见 [会话文档](./sessions.md)）、定时提醒与定时任务（`schedule_wake`，应用运行中才触发，靠 `powerMonitor` 重启定时器）、记忆抽屉（展示长期记忆，支持单条删除（卡片 hover 出删除按钮，行内二次确认）与二次确认后清空全部）、附件（按实体会话落盘）、设置（含「浏览器」页签：受控浏览器状态与一键启动/唤起）、待办抽屉（完整列表与抽屉内新增/编辑）、成品抽屉、模型列表、项目区（联系人列表下方的项目面板：项目选择与资料、目录树浏览、项目规范／记忆编辑；项目列表持久化、Bot 选择只存主进程内存，详见[项目模型](./projects.md)）、Markdown Viewer（双击 .md 走「打开方式」→ Parallax，或右栏应用快捷入口打开；一文件一窗口、menu 不弹；窗口菜单：文件[打开]、编辑[阅读/编辑模式切换]、Ctrl+S 保存写回、未保存关窗确认，空态提供「打开文件」按钮）。
