# Bot 欢迎页与宿主桥接

编写 welcome.vue 或修改欢迎页编译、隔离、主题和输入框通信前阅读。

全局约定与按任务读取索引见 [AGENTS.md](../../AGENTS.md)。文中源码路径以项目根目录为基准；模块内缩写路径结合上下文理解。

## Bot 欢迎页

- 按来源读取定义目录下固定的 `welcome.vue`；内置随资源打包，用户直接放在 `~/.parallax/bots/<id>/`。`bot.json` 不增加欢迎页字段。未提供或编译/渲染失败时显示默认欢迎页；对话卡内的默认页展示该 Bot 的名称与描述。错误记入 renderer.log。
- 仅空会话展示，开始对话后隐藏，清空后重新读取；欢迎页不进入模型上下文和会话历史。创建/切换回 Bot 后可加载修改后的文件。
- Bot 空会话之间切换时保留旧欢迎页，目标页在隐藏的 iframe 中加载并测量高度，就绪后一次替换；旧页在切换期间禁用交互，快速连续切换只接纳最后一次加载。默认欢迎页仅在未提供自定义页或加载失败时展示，不作为加载中的过渡页。
- 单文件 Vue SFC：支持 HTML `template`、JavaScript `script setup`（也可无脚本）和 CSS `style` / `style scoped`；可从 `vue` 导入响应式 API，不支持 TypeScript、外部依赖、外部文件、CSS modules 或 CSS `v-bind()`，动态样式用模板 `:style`。
- 宿主传入 `bot` 属性（`BotCard` 展示信息），通过 `defineEmits(['fill', 'send'])` 向宿主发送文本：`fill` 填写输入框，`send` 复用输入坞发送链路。页面无权直接使用 `window.parallax`、Node、网络或本地文件；内联图片使用 data URL。
- 页面在 `sandbox="allow-scripts"` 的 iframe 中运行，通过经过来源检查的消息接口通信。iframe 与其文档背景都使用 `--summon-card-bg`，与宿主对话卡底色一致；宿主同步主题 CSS tokens，颜色/字体/圆角/阴影继续使用变量。内容高度自动适配，短页面由宿主在输入坞上方的可用对话区垂直居中，长页面从顶部正常滚动。
- 主进程编译入口为 `main/services/bot-welcome.ts`，IPC 为 `bots:welcome`，渲染容器为 `BotWelcome.vue`；不把自定义组件直接挂入应用根。

```vue
<script setup>
defineProps({ bot: Object })
const emit = defineEmits(['fill', 'send'])
</script>
<template>
  <section>
    <h1>{{ bot.name }}</h1>
    <p>{{ bot.description }}</p>
    <button @click="emit('fill', '请帮我整理这些资料：')">整理资料</button>
  </section>
</template>
<style scoped>
section { color: var(--ink); font-family: var(--font-ui); }
button { color: var(--ink); background: var(--agent-raised); }
</style>
```

## 点击填入输入框的桥接链路

欢迎页是独立 Vue SFC，编译后在 iframe 内运行。宿主提供以下事件接口，欢迎页不直接访问主界面的输入框：

1. 欢迎页调用 `emit('fill', text)` 或 `emit('send', text)`。例如 `src/main/agent-runtime/bots/draft/welcome.vue` 参考 Atlas 的线条插图与文字选项风格，采用居中的上下布局：上方根据所选方向展示层叠的界面稿、带中文节点的分支流程图或台灯产品草图，三幅插图保持相同尺寸与蓝灰配色；下方依次为以 `|` 分隔的三个设计方向与独立的中性反差「开始设计」按钮，不展示标题。默认选中「界面原型」，切换方向同步更新选中态和插图，按钮位置固定。点击「开始设计」传入所选方向的 `prompt`，只填写输入框。
2. 主进程 `src/main/services/bot-welcome.ts` 编译 SFC，经 `bots:welcome` 返回编译结果；结果类型 `BotWelcomePage` 定义在 `src/shared/bot-protocol.ts`。
3. 渲染层 `src/renderer/src/services/bot-welcome.ts` 的 `welcomeDocument()` 生成 iframe 文档；`createApp()` 注入 `onFill`／`onSend`，把 Vue 事件转成 `parent.postMessage({ channel: 'parallax-welcome', type, value }, '*')`。
4. `src/renderer/src/windows/menu/components/BotWelcome.vue` 的 `receive()` 校验消息来源为当前 iframe、通道正确、页面已就绪且文本是字符串；文本去除首尾空白、最多保留 20000 字符，非空才向外触发 `fill`／`send`。
5. `src/renderer/src/windows/menu/MenuApp.vue` 通过 `@fill="fillComposer"` 接收事件，将 `message.value` 替换为文本并聚焦输入框。`@send="sendWelcomeMessage"` 则在非忙碌时先填写，再调用 `submitFromInput()`，复用附件、输入历史与命令处理。

这套接口属于 Bot 欢迎页与宿主的交互约定；`fill`／`send` 的消息封装目前在上述桥接文件中实现，不属于 `src/shared/agent-protocol.ts` 的 Agent 对话消息。修改时同步维护 iframe 发送端、宿主接收端和本文档。

Forge 欢迎页采用紧凑的左对齐介绍，标题下方展示写邮件、查快递、找资料的使用场景，不提供输入框；点击「开始构思」，通过 `fill` 将包含「Bot 名称」「核心功能」「所需工具」的创建模板填入聊天框，工具字段附带读取文件、修改文件、桌面操作、联网搜索的选项，由用户补充后发送。

Atlas 欢迎页保留问号轨道图，以「给我讲个有趣的」搭配物理、历史、数学、文学四个可选学科及「知识。」作为开场提示，默认选择物理；保留下方「聊聊这个问题」按钮，点击通过 `fill` 将「给我讲个有趣的{所选学科}知识。」填入聊天框，不直接发送。

CodeReviewer 欢迎页以紧凑审查单说明范围、关注重点与交付结果，「开始审核」位于三条说明的右侧并垂直居中，点击填入默认 changelist 审核模板。Programmer 欢迎页提供「实现功能」「修复问题」「代码审查」三个直接入口，点击即填入对应任务模板，不再先选类型再点击开始。两页均不提供输入框，通过 `fill` 交由用户补充项目路径和需求后发送。

Codex 与 Claude 欢迎页沿用 Draft 的蓝灰线稿风格，背景跟随宿主主题，居中展示放大的静态插图。Codex 使用代码编辑器插图，Claude 使用任务文稿插图；宿主传入的 Bot 头像和「Codex 代理」「Claude 代理」文字分别嵌入图内标题栏。两页均不提供任务选项和按钮，也不触发 `fill` 或 `send`。
