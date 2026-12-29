# 子应用开发规范

修改 apps 子应用、独立窗口、IPC 命名空间或文件关联前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 子应用开发规范（apps/）

一个 exe 承载多个自治子应用，互不引用（首个落地：viewer，Markdown 只读查看器）。
验收标准：**新增一个应用 = 建目录 + `main/apps/registry.ts` 加一行，不改 `main/index.ts`、不改 `preload/index.ts`。**

### AppModule 契约（`main/apps/types.ts`，唯一来源）

- `id`：IPC 通道前缀、数据目录名（`~/.parallax/<id>/`）
- `createWindow(launch?)`：创建窗口；一文件一窗口、不复用
- `registerIpc()`：只注册 `<id>:<action>` 命名空间通道；channel 常量进 `shared/channels.ts`（禁止散落魔法字符串），跨主/渲染的结果类型进 `shared/types.ts`
- `matchLaunch(argv)`：识别文件关联启动意图；只认「绝对路径 && 后缀匹配 && existsSync」，忽略 `-` 开头开关与 electron 自身路径，dev/prod 通用
- `fileAssociations`：electron-builder 声明，需手工同步进 `package.json` build 段；只挂「打开方式」候选、不抢默认关联，icon 必须是 .ico

### 新增步骤

1. `main/apps/<id>/`：`index.ts`（AppModule 实现）+ `window.ts`（BrowserWindow，webPreferences 自己写，不引 windows/manager）+ `ipc.ts`
2. `main/apps/registry.ts` 加一行
3. `renderer/src/apps/<id>/`：`index.html`（script 引 `./main.ts`）+ 入口 + 页面；构建入口由 `electron.vite.config.ts` 自动扫描，输出保持目录结构（`src/apps/<id>/index.html`），主进程加载路径以 `apps/<id>/window.ts` 内常量为准

### 依赖纪律

- 照片应用的窗口图标与 Windows 任务栏图标使用 `assets/logo.ico`；图片文件关联使用独立的 `assets/photo.ico`；资料卡与最近应用入口保留 `assets/svg/照片.svg` 的单色照片图标。
- Markdown 应用的窗口与 Windows 任务栏图标使用 `assets/logo.ico`；资料卡与最近应用入口保留原 Markdown 图标，文件关联继续使用 `assets/viewer.ico`。
- apps 可引用：`renderer/src/components/`、`renderer/src/styles/`、`shared/`、`main/apps/types.ts`
- 禁止 apps 之间互相 import；禁止引用 main 全局 services 与 `windows/manager.ts` 的内部实现——需要全局能力走 IPC 通道
- app 窗口不进 manager 的窗口表：不享受 `broadcast()` 推送、不做失焦隐藏；需要全局事件自己经 IPC 订阅或扩展机制

### 通用 invoke/on 与命名空间白名单

- 渲染层经 `window.parallax.invoke(channel, ...args)` 走通用 IPC（参数自动递归去 Vue Proxy）；经 `window.parallax.on(channel, listener)` 订阅主进程推送（同一套白名单，返回取消订阅函数）；现有显式方法不经白名单、行为不变
- 主进程创建窗口时用 `ipcNamespaceArguments()` 注入 `--parallax-namespaces=`，preload 只放行 `^<ns>:` 通道；全局前缀唯一来源是 `shared/channels.ts`
- app 窗口只授权**自己 + 全局前缀**（应用之间互不可见）；全局窗口（manager.ts 的 baseWebPreferences）授权全部已注册 id

### 启动调度

`main/index.ts` 纯调度、零应用逻辑：启动与 `second-instance` 均遍历 registry 过 `matchLaunch`，命中只开应用窗口、menu 不弹（热键仍可唤出），未命中走原有流程；app 窗口全部关闭后 App 不退出（沿托盘常驻现状）。
