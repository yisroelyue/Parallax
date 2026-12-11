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
│  └─ windows/manager.ts    # BrowserWindow 创建、几何、失焦隐藏（apps 窗口不走这里）；
│                           #   summon 唤出卡与 sidePanel 资料窗口（见 [唤出卡](./summon.md)）
├─ preload/index.ts         # contextBridge 暴露 window.parallax，结构见 ParallaxApi（shared/types）
├─ shared/                  # 主/渲染共用：channels（IPC 通道名集中定义）、types（AppSettings、
│  │                        #   ApiProfile、ParallaxApi 等）、agent-protocol、bot-protocol、session（实体 key
│  │                        #   与会话快照/日志类型）、chat（消息落盘编解码）、attachments、platform（平台预设）、
│  │                        #   project-protocol（项目与项目选择）、testing-protocol（测试控制协议）
└─ renderer/
   ├─ summon.html              # 唤出卡 HTML 入口（无启动动画，挂载 MenuApp）
   ├─ sidePanel.html           # 资料窗口 HTML 入口
   └─ src/
      ├─ entries/*.ts       # 各窗口入口（summon.ts、sidePanel.ts）
      ├─ apps/*/            # 子应用入口（index.html + main.ts + App.vue…），
      │                     #   electron.vite.config.ts 自动扫描进构建，输出保持目录结构
      ├─ services/          # agent-client（渲染层 Agent 客户端，IPC 流式）、markdown、
      │                     #   todos、palette-filter、attachments
      ├─ components/        # MarkdownView
      ├─ windows/           # 各窗口根组件；目录仍为 menu/，卡片复用其中的 MenuApp.vue；
      │                     #   chat.ts（按实体隔离的会话 store）、commands.ts、
      │                     #   panel.ts、tool-display.ts、components/（消息气泡、工具步骤、提问卡、
      │                     #   附件条、会话详情、右栏 ContactPanel/ProjectPanel、抽屉等）、
      │                     #   pages/（Todo/Memory/Settings 代码保留，卡片模式下入口收起）
      └─ styles/            # tokens.css（主题变量）、base.css、markdown.css
assets/                     # 字体、图标、SVG（打包进安装包）
```

## 功能范围

已实现：唤出卡（消息卡只显示最新一条消息，对话卡显示完整对话；复用 `MenuApp` 并隐藏完整窗口外壳，详见 [唤出卡](./summon.md)）、独立资料窗口（当前任务、待办、记忆、成品、密码本、设置；默认屏幕左侧 20% 宽、90% 高，可切右侧）、消息流（Markdown + mermaid、工具步骤、提问卡、`/` 命令、流式排队、↑↓ 输入历史、清空并新开会话、`/retry`、`/compact`、`/status`）、主 Agent 会话与 Bot 委托（主 Agent 用 `delegate_to_bot` 委托，结果写 Bot 会话并给主对话一条应用通知，可用 `read_bot_session` 查看；`notify_agent` 运行中上报；会话存储与记忆行为见 [会话文档](./sessions.md)）、桌面与浏览器工具（保留独立实现，本版暂不提供给 Bot 和 Agent；详见[自动化文档](./automation.md)）、用户 Bot（`~/.parallax/bots/<id>/` 协议目录，`bot.json` + `tools.js` 自有工具由主进程加载）、定时提醒与定时任务（`schedule_wake`，应用运行中才触发，靠 `powerMonitor` 重启定时器）、附件（按实体会话落盘）、Markdown Viewer（双击 .md 走「打开方式」→ Parallax，一文件一窗口；窗口菜单：文件[打开]、编辑[阅读/编辑模式切换]、Ctrl+S 保存写回、未保存关窗确认，空态提供「打开文件」按钮）。联系人、项目区等完整窗口功能仍保留代码，但不在卡片中开放入口。
