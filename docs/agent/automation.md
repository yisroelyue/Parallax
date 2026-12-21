# 桌面与浏览器自动化

修改桌面操作工具、桌面坐标与截图、动作回执、CDP 或受控浏览器前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 桌面操作工具

桌面工具注册为懒加载的 `desktop` 工具组（仅 Windows）：主 Agent 先 `load_tools({names: ['desktop']})` 整组加载后调用，Bot 需在工具白名单里显式声明成员名；内置 Bot 默认不分配。全局同一时刻只允许一个会话操作桌面，同批桌面调用按声明顺序串行；主 Agent 会话清空或退出、Bot 执行结束时清理会话状态与租约。`koffi` 调用 user32；原生接口首次调用才初始化。

**视频流采集与静态回退**：优先用一个隐藏采集窗口（`src/renderer/capture.html` + `entries/capture.ts` + `services/desktop-capture.ts`，`show:false`、不可聚焦、不进任务栏、`backgroundThrottling:false`）承载目标显示器的 `MediaStream`（`getUserMedia` + `chromeMediaSource: 'desktop'`），主进程经 `capture:*` 通道下发命令（实现见 `tools/desktop/native/stream.ts`，协议类型在 `shared/capture.ts`）。`focus_window` 时预热目标显示器所在流；动作前 `arm` 直接以当前视频帧为基线，动作后采集页按帧比对并在变化/超时时回报事件（阈值与静态路径共用 `shared/frame-diff.ts`：动作点附近局部变化 > 1.2% 或整屏 > 0.05% 即判定变化）；截图与动作回执图直接取当前视频帧按区域裁剪编码。视频流路径下变化已确认时默认只等约 100ms 画面稳定（模型显式传 `waitAfterMs` 时照旧额外等待）；无变化时不再像静态路径那样固定多等 200~300ms；`screenshot` 在流可用时 `delayMs` 默认 0（静态回退仍为 250ms）。流启动失败、无新帧、尺寸异常或响应超时时自动回退到 `desktopCapturer` 静态缩略图比对与 `capture()` 截图（失败后 30 秒内不再尝试启动）。采集流只在桌面任务真正使用工具期间存在：`focus_window`/首次取流时启动，桌面租约释放、被其他任务接管、空闲 60 秒或应用退出时停止并销毁隐藏窗口；只为当前目标窗口所在显示器保留一路流，切换显示器时重建。静态回退路径仍用 `desktopCapturer` 按需截屏，坐标契约与返回格式两条路径完全一致（共用 `finishCapture`）。

坐标契约只有一条：**模型给的一切坐标都是那张截图自己的视觉图像素**（左上角 0,0），屏幕物理坐标与显示器相对坐标只在主进程内部出现。截图默认截**目标窗口**（`windowRect` 与显示器求交），`full: true` 才截整屏；`region` 是**显示器内相对坐标**，只用于放大查看，返回的图标记 `viewOnly`、不能作为点击基准。越界坐标先按「屏幕绝对物理坐标」自动换算（模型最常见的误用），换算失败才报错，且报错必须带该图的有效范围、覆盖的屏幕区域与显示器原点，让模型一次改对而不必重截。

动作是否生效不再交给模型看图判断：`mouse_click`/`keyboard_type`/`key_press`/`mouse_drag`/`mouse_scroll` 在动作前记录变化基线（视频流当前帧，回退时为本地缩略图），动作后在本地按帧或轮询比对（1.5s 内局部 > 1.2% 或整屏 > 0.05% 即判定变化），并把「画面已变化 / 无变化」、窗口回执（新窗口、关窗、前台切换）与**操作后的新截图**一起返回（`observe` 默认 true）。因此旧截图失效后模型无需额外截图确认。防呆：单次 Bot 执行截图预算 40 张；同一物理坐标连续点击第 3 次直接拒绝，键盘/滚动会重置计数；Bot 会话执行器连续 6 次截图（含失败）或同一错误连续 3 次（去数字后比对签名）即终止本轮。

图片只附在当次 LLM 请求尾部，对话原文、会话日志与请求报文只保留脱敏文本；证据图保存在具体任务或一次性执行的会话目录内 `screenshots/`（目录结构见[会话文档](./sessions.md)），不自动清理。浏览器截图只在工具返回里附当次请求，不写文件。打包时 `koffi` 与 `@koromix/koffi-win32-*` 的原生文件必须从 asar 解包。

## 浏览器通道（CDP）

浏览器工具通过 Chrome DevTools Protocol 操作：`agent-runtime/tools/browser-tools.ts`（工具定义）+ `tools/browser/cdp.ts`（客户端）。`core.ts` 注册 `browser` 工具组，成员从工具定义生成。Agent 先 `load_tools({names: ['browser']})` 整组加载，再 `browser_connect({launch: true})` 自行启动或复用受控浏览器，随后导航、快照、点击与输入；也可加载单个工具。Bot 通过 `tools: ['browser']` 整组分配，见 [Bot 定义](./bots.md)。主 Agent 清空会话或退出、Bot 执行结束时由 `clearBrowserSession` 关闭连接，浏览器进程保留。

- **只连回环**：默认端口 9222，页面级 WebSocket 直接连 `/json/list` 给出的 `ws://127.0.0.1:*`（拒绝非回环地址）；新建/关闭标签页走 HTTP 端点 `/json/new`、`/json/close`，不维护浏览器级连接。命令按 id 多路复用，单条 15 秒超时，连接断开后所有在途命令立即失败。
- **受控浏览器**：`browser_connect({launch: true})` 自动找 Chrome / Edge（找不到 Edge 兜底）并用 `~/.parallax/browser/profile` 启动，profile 独立于用户日常浏览器，需要登录的站点在里面登录一次即可长期复用。启动参数带 `--disable-features=HttpsFirstModeV2,HttpsFirstBalancedMode,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable`：新版 Chrome 的 HTTPS-First 会把 `http://` 导航自动升级成 `https://`，而内网系统常常只有 HTTP 可用（HTTPS 证书不匹配或 nginx 直接 403），不关会连登录页都打不开。**四个 feature 缺一不可**——用过的 profile 会残留旧的 HTTPS-First 状态，只关 Balanced 仍然会升级（实测 `ci.veryai.cn` 只加 Balanced 时仍被升级成 HTTPS 并 403）。
- **元素编号**：`browser_snapshot` 返回 `#编号 角色 "名称"` 清单（最多 150 个，仅可见元素），在页面保存选择器路径与身份特征，不注入元素属性、不持有 DOM 引用。路径优先唯一 id，其次唯一 `data-testid` / `name` / `aria-label`，最后用 `nth-of-type` 结构链；开放的 Shadow DOM 逐层解析。操作时重新查询并校验标签、角色、名称等特征，同一结构重渲染后仍可使用编号；结构、文字或身份发生变化时需重新 snapshot，避免误操作。新 snapshot 会替换编号表；CSS `selector` 直接寻址保持可用。
- **交互检查**：`browser_click` / `browser_type` 共用可见性（含 CSS、祖先透明度与至少 2px 尺寸）、两次 rAF 矩形稳定性、禁用状态与中心点 hit-test 检查；允许命中祖先/后代并穿过开放的 Shadow DOM。检查不通过则返回具体原因和重新 snapshot / 改用 selector 的提示；遮挡错误带遮挡者标签与文本。输入另外检查可编辑、只读及焦点状态，通过后沿用 `Input.dispatchMouseEvent` / `Input.insertText` 真实输入管线。
- **等待稳定**：`browser_wait` 原有 index / selector / text 出现等待行为不变。可选 `settled: true` 等 DOM complete、无可见 loading 元素（`.el-loading-mask`、`[class*="loading"]`、`[aria-busy="true"]`、`[role="progressbar"]`，包括开放影子树）、DOM 内容指纹及文档尺寸连续约 500ms 稳定；`networkIdle: true` 等未完成请求为 0 且连续 500ms 无网络活动。两模式及原目标条件可组合，需同时满足。沿用 `timeoutMs`（默认 5s，200ms～30s），新增模式超时抛出错误，包含 DOM 状态、可见 loading 数与未完成请求数。自动动作回执的 `settle()` 同样采用渲染稳定检查（4s 上限），超时不静默成功。
- **网络跟踪边界**：每条页面连接在返回调用方前启用 `Network.enable`，跟踪 requestWillBeSent / loadingFinished / loadingFailed，重定向按 requestId 去重；状态随连接清理，无每次 wait 新增的监听器。只能观察启用后的当前页面通道，无法追溯连接前请求，也不覆盖独立 worker / 跨进程 iframe 目标；WebSocket 不计入，长轮询 / SSE 会阻止空闲。通用 loading 选择器可能误判常驻 loading 类名；持续更新的 DOM 也会超时。渲染判定是采样，不代表 canvas 动画或所有业务数据已完成。
- **其他读取**：`browser_read` 读正文/元素值，`browser_screenshot` 截视口/元素/整页，`browser_eval` 是兜底手段。确定性回归执行 `node --import tsx --test testing/browser.spec.ts`，使用本机 Chrome / Edge 的无头实例、临时 profile 和本地 HTTP 测试页面，不接触用户会话；可用 `PARALLAX_TEST_BROWSER` 指定浏览器路径。
- **自动回执**：`browser_click` / `browser_type` / `browser_navigate` 默认在动作后返回最新页面结构（`observe: false` 关闭），不额外截图确认；`BROWSER_ACTION_TOOLS` 让 Agent 与 Bot 执行器丢弃待发送的旧图片。Agent 截图只附在本轮请求尾部，原文、日志与工具事件只保留文字说明。
- 工具共享 `browser` 独占组（同批串行）；不需要桌面租约，浏览器窗口可以不在前台。
- **手动入口**：设置弹窗「浏览器」页签（`SettingsDialog.vue`）通过 `browser:status` / `browser:open`（`main/services/browser-host.ts`）查询并拉起同一个受控实例，方便提前打开并登录站点；`browser_connect` 端口不通时的报错也指向这条路径，并说明日常浏览器无法中途开启调试。
