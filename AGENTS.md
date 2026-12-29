# AGENTS.md

Parallax：Electron + Vue 3 + TypeScript 桌面 Agent。

## 全局约定（必读）

- 全中文注释与文档；回复用户使用中文，称呼「老大」。
- 不确定的实现先问，不要猜着改。
- Agent 核心源码在 `src/main/agent-runtime/`，主进程内嵌、函数调用驱动；协议类型的唯一来源是 `src/shared/agent-protocol.ts`，改动不改变消息语义。
- 渲染进程不直连外部 LLM HTTP（CORS），一律走主进程。
- 颜色、字体、圆角、阴影只用 `src/renderer/src/styles/tokens.css` 中的变量，组件里不写死色值。
- 新窗口沿用「每个窗口一个 BrowserWindow + 独立 HTML 入口 + 独立 entry」的结构。例外：吸附在对话卡侧边的资料卡保留独立 HTML 入口与 entry，但作为对话窗口内的 `WebContentsView` 子视图挂载，不单独创建 BrowserWindow。
- 渲染进程传给主进程的对象**必须先在渲染层 `toPlain()`**（`src/shared/plain.ts`）：IPC 参数在**进入 preload 之前的 contextBridge 层**就被序列化，Vue 的 `reactive`/`ref`（Proxy）会在那里直接抛「An object could not be cloned」，preload 里的去代理来不及执行。典型踩坑：消息对象本身是新建的普通对象，但 `toolEvents`/`attachments`/`fileChanges` 是代理数组——空数组能过桥，一旦有元素就失败。preload 的 `invoke` 仍会兜底展开一次。
- 同一概念只留一份实现：Agent 协议在 `src/shared/agent-protocol.ts`，Bot 定义、卡片与规范类型在 `src/shared/bot-protocol.ts`，性格预设文案只在 shared 的 `PERSONALITY_PRESETS`。
- 主进程是会话唯一写者；数据路径使用 `PARALLAX_PATHS`，保证测试数据隔离。改会话生命周期前先读下表中的会话文档。

## 技术栈

Electron 38 + Vue 3.5（Composition API，无 Pinia / 无 router，渲染层状态是 `windows/menu/chat.ts` 手写 store）+ electron-vite 5 + TS 5.6；markdown-it + highlight.js + KaTeX + mermaid。无 lint；确定性检查见 `test:session` / `test:bot` / `test:trace`，测试契约见 [testing.md](./docs/agent/testing.md)。

路径别名：`@renderer` → `src/renderer/src`、`@shared` → `src/shared`、`@assets` → `assets`。

## 按任务读取（开始相关工作前）

根据任务描述和将修改的模块，只打开下表命中的专题；跨模块任务读取对应的多份文档。仅定位文件时可先用 `rg --files`／`rg`，不要启动时一次性读取整个文档目录。路径覆盖主进程、渲染层与 shared，按主题选择文档。

| 任务／涉及模块 | 必读文档 |
|---|---|
| 定位源码入口、目录职责或现有功能 | [项目结构与功能范围](./docs/agent/architecture.md) |
| 修改 MenuApp 布局、联系人、日志面板、抽屉或会话切换交互 | [主界面布局与交互](./docs/agent/ui.md) |
| 修改 ``Ctrl+` `` 唤出对话卡、卡片窗口定位或卡片内对话 | [唤出卡与全局热键](./docs/agent/summon.md) |
| 修改 LLM 循环、工具注册、调度、权限或按需加载 | [Agent 运行时与工具](./docs/agent/runtime.md) |
| 修改 Bot 身份、规范、头像、自有工具或加载删除逻辑 | [Bot 定义、规范与加载](./docs/agent/bots.md) |
| 编写 welcome.vue 或修改欢迎页编译、隔离、主题和输入框通信 | [Bot 欢迎页与宿主桥接](./docs/agent/bot-welcome.md) |
| 修改桌面操作工具、桌面坐标与截图、动作回执、CDP 或受控浏览器 | [桌面与浏览器自动化](./docs/agent/automation.md) |
| 修改会话协议、Task 创建／继续／删除、清空、落盘、上下文、Bot 唤醒、定时任务或记忆 | [会话、上下文与数据存储](./docs/agent/sessions.md) |
| 修改 apps 子应用、独立窗口、IPC 命名空间或文件关联 | [子应用开发规范](./docs/agent/apps.md) |
| 运行或修改测试桥、即席测试、端到端用例、断言、报告与隔离机制 | [自动化测试契约](./docs/agent/testing.md) |
| 新增 IPC、窗口或工具，运行开发／构建／打包命令，或排查环境问题 | [开发链路、命令与常见问题](./docs/agent/development.md) |

## 文档维护

- 根 `AGENTS.md` 只保留全局约定、技术栈与读取索引；具体模块机制、示例和排错步骤写入对应专题。
- 行为或约定变化时，同步更新对应专题；新主题需要新增文档时，同时在上表补上读取触发条件。
- 一条详细约定只在一份专题维护，其他文档用相对链接引用；仓库路径按项目根目录理解，模块内缩写路径结合上下文理解。
- 专题是按任务手动读取的文档，不通过 `@` 导入全文；`CLAUDE.md` 继续只导入根 `AGENTS.md`。
