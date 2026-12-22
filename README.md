# Parallax

Electron + Vue 3 + TypeScript 桌面 Agent，用户数据在 `~/.parallax`。

## 开发

```bash
npm install
npm run dev
```

## 构建与运行

```bash
npm run build
npm start
```

## 打包 Windows 安装程序

```bash
npm run dist:win
```

安装包会生成在 `release` 目录。

## Bot

用户可从「Bot · 应用」面板选择 Bot，输入任务后直接调用；主 Agent 的 system 前缀常驻 Bot 清单，可据此通过 `delegate_to_bot` 委托任务。两种入口共享任务状态和结果通知。Bot 完成、失败或中断后，主 Agent 会收到内部事件并继续处理。

Bot **全部为固定预设**，不支持用户创建，也没有扫描目录或热加载。定义唯一来源是 `src/main/agent-runtime/services/bot-service.ts`，新增 Bot = 在该文件里加一份 `BotDefinition`：

```ts
const EXAMPLE_BOT: BotDefinition = {
  id: '示例', name: '示例', description: '一句话说明用途',
  icon: '<svg .../>',                       // 内联 SVG，省略则用默认图标
  instructions: '## 职责\n...',              // 系统指令，支持 {{PARALLAX_TEMP_DIR}}
  tools: ['read', 'ask_user_question'],     // 执行层白名单，须是已注册工具名
  maxSteps: 10, timeoutMs: 120_000,
}
```

需要脚本等磁盘资源的 Bot 才填 `resourcesDir`（绝对路径，支持 `{{PARALLAX_BOT_DIR}}` 占位符），资源由定义方自行保证存在。

任务状态与待处理事件保存在 `conversation/bot-state.json`。应用中断后，运行中的任务标记为「已中断」；未确认的主 Agent 后续处理会恢复，但恢复回合只允许只读核对，避免重复执行有副作用的工具。

## 结构约定

- 渲染进程不能直接访问 Node.js。需要桌面能力时，在 `src/main` 注册 IPC，再通过 `src/preload` 暴露最小 API（`window.parallax`）。
- 每个窗口一个 `BrowserWindow` + 独立 HTML 入口（`src/renderer/*.html`）与 entry（`src/renderer/src/entries/*.ts`）。
- 主题色、字体、圆角、阴影统一使用 `src/renderer/src/styles/tokens.css` 的变量。
- 外部 LLM 等 HTTP 请求必须走主进程，不能从渲染进程直连（CORS）。

## 许可证

Parallax 采用 [MIT + No Claude（MITNC-1.0）许可证](./LICENSE)。
