# 自动化测试契约

运行或修改测试桥、即席测试、端到端用例、断言、报告与隔离机制前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## 自动化测试（AI 迭代契约）

`node --test testing/summon-drag.spec.cjs` 通过窗口替身运行真实窗口管理逻辑，验证独立窗口、首次加载取消、关闭与重开、对话卡在副屏工作区内的三档定位、任务栏输入卡定位与总宽、多行输入和帮助页切换。

`node --test testing/taskbar-layer.spec.cjs` 验证输入卡 owner 绑定、重复绑定不写入、副屏任务栏选择、DPI 坐标转换、原生接口暂不可用后的重试，以及销毁窗口保护。实际验收需在不启用补救轮询的情况下反复提升任务栏，检查原生命中窗口与焦点；单独检查 `isVisible()` 无法发现遮挡。owner 销毁恢复可在隔离实例中用临时窗口模拟，不重启用户的 Explorer；退出后不得重建输入卡。

`node --import tsx --test testing/fs-edit.spec.ts testing/context-images.spec.ts` 验证真实文件缩进容错、歧义保护、中文和 CRLF，以及本地模型接口替身下压缩后连续预览与 PNG 视觉载荷。`testing/stream-paragraph.spec.cjs` 同时覆盖连续取消后快照刷新时的轮次位置。

`node --test testing/side-panel-navigation.spec.cjs` 运行资料窗口真实组件脚本、窗口管理与全局热键注册逻辑，以 DOM／窗口替身验证导航顺序、方向键循环与焦点跟随、编辑和模态状态避让、热键切换、失焦隐藏、重新聚焦与 DevTools 豁免，以及首次加载期间取消唤出。

`node --test testing/stream-paragraph.spec.cjs` 直接运行渲染层 chat store，验证执行期间按轮次分段、普通 Bot 工具后的正文分段，以及同轮增量连续、纯工具轮次不产生空段。

`npm run test:bot-mention` 直接运行渲染层 chat store，以 IPC 替身验证单独 `@Bot` 不导航、不创建回合、正文剥除引用后进入目标上下文、后续消息续原任务、会话型与一次性分流、引用边界、忙时拒绝排队和附件默认说明；不调用外部模型。


架构：**旁路测试桥 + stdio 协议 + 自包含报告**，五层各司其职——外部 AI 代理（迭代主体）→ `testing/` 装备（quick / cli / transport / runner / assertions / judge / reporter / report / suite）→ stdio 前缀行 JSONL（`##PARALLAX-TEST##`，免疫 stdout 噪音）→ `src/main/testing/` 桥（仅 `--parallax-test-mode` 激活，转发既有 service）→ 业务层零感知。协议类型唯一来源：`src/shared/testing-protocol.ts`。渲染层子应用（photo）例外地可被桥穿透：`photo.open` 建窗等就绪、`photo.call` 经 executeJavaScript 驱动页面注册的真实组件函数（`apps/photo/testing.ts`，测试模式 URL 标记 `parallax-test=1` 才挂载，生产零暴露）。

隔离范围：测试模式隔离 userData 与数据根（`PARALLAX_TEST_HOME`），fixture 会复制成一次性用例目录；跳过全局热键注册，单实例锁因 userData 不同自然绕过。文件和命令工具仍可访问整个磁盘，用例须通过 `${caseDir}` 指向一次性目录。无测试开关时零行为变化；`testing/` 不进打包产物。**agent-runtime 内部数据路径必须走 `PARALLAX_PATHS`**，否则隔离写穿。

- **LLM 策略**：全真实调用。凭据零配置：直接读用户配置（`~/.parallax/setting/parallax_settings.json`）的当前 profile，与生产 `withLlmConfig` 同一来源同一语义 → 经 `settings.provision` 写入隔离数据根 → app 侧仍走生产读设置链路；apiKey 不进用例、报告与事件记录。
- **确定性检查（不依赖 LLM）**：`npm run test:session`（会话目录布局、清空换目录、写入守卫与旧会话丢弃，以及主 Agent 历史的冷启动读取、恢复续聊、上下文隔离、原目录续写、无效路径与损坏记录拒绝）、`npm run test:bot`（Bot 定义、用户目录加载、会话执行、状态与工具权限）、`npm run test:trace`（请求报文脱敏、内联载荷省略、单条 4MB、错误合并、换会话后的文件）。
- **Office 脚本检查**：`npm run test:office`，通过三个独立文档工具启动真实 Python，在独立临时目录覆盖中文创建、读取、另存修改、公式保留、范围限制、原件保护、损坏文件、取消与进程启动失败，以及跨格式参数拒绝、PPT 宽屏绘制、渐变、透明度、中文字体、图片和失败时不发布半成品。运行前使用目标 Python 安装 `src/main/agent-runtime/bots/office/scripts/requirements.txt`，需要独立解释器时设置 `PARALLAX_OFFICE_PYTHON` 为其绝对路径；默认使用 PATH 中的 python，不跳过缺依赖的测试。真实模型链路使用 `bot-office.yaml`，构建后执行 `npm run test:e2e:nobuild -- --filter bot-office`，覆盖三类文件制作和同任务继续修改。
- **联网工具确定性检查**：`npm run test:web-tools`，使用隔离设置目录和接口替身，覆盖独立密钥保存／清除、请求格式、结果来源、空搜索、正文截断、无效参数、服务错误、响应大小限制和取消，不消耗真实搜索额度。
- **Bot 后台检查**：`npm run test:bot-background`，隔离数据根，覆盖 CJS/ESM、动态新增与自动热重载、空闲及业务文件变更不扫描、失败版本隔离、定时器与监听清理、删除前中止与等待、资讯配置修改、每日触发、跨重载去重、暂停、无订阅不设定时器、恢复重算、错过跳过、多订阅隔离及清空对话保留订阅；`test:bot` 同时验证后台续原 Task、单独取消排队唤醒、跨 Bot 与已删除 Task 拒绝发送。不访问真实搜索或外部模型。
- **Task 与一次性检查**：`test:bot` 覆盖必填字段、可见清单过滤、同 Bot 多 Task 隔离、冷启动读取与继续、删除、CLI 历史重放；`test:wake` 覆盖一次性成功／失败／取消仅发送一次结果、不写主 Agent 通知、不唤醒，以及诊断保留。真实模型委托用例用 `expect.botResult` 等待消息卡事件，具体写法见 [测试指南](../../testing/README.md)。
- **常驻 CLI 检查**：`test:bot` 中的 `codex-bot.spec.ts` 使用 `cli-fixture.ts` 启动真实本地协议替身，验证两种客户端跨轮 PID 不变、切换目录后新开、中文跨字节解码、完成前正文增量、协议中断后的连接复用、超时兜底回收、崩溃重连、配置变化及销毁；不启动真实模型调用，不读取真实 CLI 历史。Bot 集成用例同时断言无代理模型调用和工具事件，结果直接保存为助手正文；会话边界用例覆盖清空、执行中切换与持久 Task 重载，确认清空事件、消息隔离、已存历史重放及不使用 resume／旧映射。
- **密码库确定性检查**：`npm run test:vault`，覆盖自由文本加密落盘、换行与空格保留、错误 PIN 与锁定访问限制、离开密码本五分钟自动锁定、返回取消计时及连续切页不延长倒计时、手动锁定清理旧计时、旧 CBC 条目字段合并兼容、编辑与空白正文校验、写盘失败回滚及损坏文件保护；数据根使用独立临时目录。
- **选区分析确定性检查**：`npm run test:selection`，通过本地 HTTP 服务检查单次无工具请求、原样追加默认解释问题或用户自定义问题与选区、携带当前历史、分析前后会话／上下文／日志／轨迹及事件不变，以及取消和空白选区不发起模型请求；数据根使用独立临时目录。
- **断言两层**：硬断言（确定性：agent.done / 工具调用子序列 / 文件终态 equals·contains·matches / frozen 冻结哨兵 / maxToolCalls / 命令应答 resultPaths·resultEquals·resultNear）+ 软断言（`judge:` 自然语言标准，复用生产 `llm/client.ts` 判定，输出 pass/reason/evidence）。
- **判定分流**：断言失败 = 产品问题（exit 1）；LLM 网络/凭据/judge 故障 = 环境失败（YAML 用例自动重试 1 次，quick 默认不重试，可 `--retry`；仍失败则 exit 2）。重试通过标记 `[重试后]` 不算产品失败。
- **即席测试（日常迭代首选）**：`npm run t -- "<消息>" [选项]` 不写 YAML 直接测一句话——`--fixture <名称>` / `-d <目录>` 一次性用例目录，`-t <工具名>` / `-f <路径:contains=…>` / `-j <自然语言标准>` 断言，`--send` 多轮，`--json` 机器读，`--save <name>` 固化成 `testing/cases/<name>.yaml`。完整参数见 [testing/README.md](../../testing/README.md)。
- **即时反馈**：终端是主通道（`report.md` 只作失败证据袋）——每步一行（工具名 + 耗时），断言失败当场内联期望/实际并给出复跑命令；`--bail` 首个失败即停，`--failed` 只重跑最近一次的非 pass 用例；连续 90s 无任何事件且无运行中工具即判停滞（`--stall` 可调），不必干等到总超时。
- **用例**：`testing/cases/*.yaml`（声明式，进 git），目录模板在 `testing/fixtures/`；`tags: [smoke]` 标最小集。多步用例支持 `${caseDir}` 绝对路径及 `${questionId}` 占位符（ask_user 应答链路）。对话数据落在隔离数据根的 `sessions/chat/`、`sessions/task/` 与 `sessions/once/`，runner 在每个用例开始前发 `conversation.reset`（删除所有实体会话目录、清空记忆库并复位 runtime），case 之间互相隔离。测试桥另提供 `session.get` / `session.clear`（按实体读快照 / 清空并新开会话）；`logs.read` 的 `conversation` 目标读当前 Agent 会话 `logs.jsonl`。字段、断言与 judge 写法见 [testing/README.md](../../testing/README.md)。
- **报告**：运行目录跑完后语义化重命名，格式 `<本地YYYYMMDD-HHmmss>__<all|smoke|filter-<子串>|quick[-<名字>]>__p<通过>-f<失败>-e<环境失败>`（例：`20261109-162256__all__p3-f0-e0`、`20261109-162313__filter-write__p1-f0-e0`），目录名即可判断哪次运行、跑了什么、结果如何。目录内 `result.jsonl`（机器读）+ `report.md`（失败节自包含：事件时间线、工具表、断言详情、日志切片、judge 理由——**AI 代理只需读 report.md 即可定位，不必访问数据目录**）。保留最近 10 次 run（按修改时间）。
- **迭代循环（AI 代理照此执行）**：`npm run t -- "<一句话>"` 探针 → 改代码 → `npm run typecheck && npm run typecheck:testing` → `npm run t -- ...` 复测（或 `npm run test:e2e:nobuild -- --failed`）→ 确认后 `--save` 固化 → 提交前 `npm run test:e2e` 全量。`npm run build` 之后才有 out/，`t` 与 `test:e2e:nobuild` 都不自动构建。

成品交付确定性检查使用 node --test testing/artifacts.spec.cjs，隔离 Electron 窗口依赖与临时数据目录，验证二进制交付、覆盖、撤销钩子、失败和取消不通知，以及直接写盘不通知。

桌面通知确定性检查使用 `node --test testing/notifications.spec.cjs`，隔离窗口依赖，验证参数校验、默认对话跳转、正文模式不切换对话、完整 Markdown 快照、窗口加载失败保留通知及成功后补入排队通知。
