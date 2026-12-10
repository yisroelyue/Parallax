import { createHash } from 'node:crypto'
import { compileScript, compileStyle, parse } from '@vue/compiler-sfc'
import type { BotWelcomePage } from '../../shared/bot-protocol'
import { findBot } from '../agent-runtime/services/bot-service'
import { readBotAsset } from '../agent-runtime/services/bot-assets'

/** 单文件欢迎页只依赖宿主提供的 Vue，避免把用户页面接入应用本身的模块和 IPC。 */
export function compileBotWelcome(source: string): BotWelcomePage {
  if (source.length > 256_000) throw new Error('welcome.vue 不能超过 256000 字符')
  let { descriptor, errors } = parse(source, { filename: 'welcome.vue' })
  if (errors.length) throw new Error(String(errors[0]))
  if (!descriptor.template) throw new Error('welcome.vue 缺少 template')
  for (const block of [descriptor.template, descriptor.script, descriptor.scriptSetup, ...descriptor.styles]) {
    if (!block) continue
    if (block.src) throw new Error('welcome.vue 不支持 src 外部文件')
    if (block.lang && block.lang !== 'js' && block.lang !== 'css' && block.lang !== 'html') {
      throw new Error('welcome.vue 仅支持 JavaScript、HTML 和 CSS')
    }
  }
  if (descriptor.styles.some(style => style.module)) throw new Error('welcome.vue 不支持 CSS modules，请使用 scoped')
  if (descriptor.styles.some(style => /v-bind\s*\(/.test(style.content))) {
    throw new Error('welcome.vue 样式中的动态值请使用模板 style 绑定')
  }
  const id = `data-v-${createHash('sha256').update(source).digest('hex').slice(0, 12)}`
  // 纯 template 页面同样通过 script setup 的内联模板编译路径。
  if (!descriptor.script && !descriptor.scriptSetup) {
    descriptor = parse(`${source}\n<script setup>const __welcomePage = true</script>`, { filename: 'welcome.vue' }).descriptor
  }
  const script = compileScript(descriptor, { id, inlineTemplate: true, genDefaultAs: '__welcome' })
  for (const binding of Object.values(script.imports ?? {})) {
    if (binding.source !== 'vue') throw new Error('welcome.vue 只能从 vue 导入，不支持外部依赖')
  }
  // 普通 script 的模板不会被 inlineTemplate 合入，统一要求 script setup，避免空白页。
  if (descriptor.script && !descriptor.scriptSetup) throw new Error('welcome.vue 的脚本请使用 script setup')
  const css = descriptor.styles.map(style => {
    const result = compileStyle({ source: style.content, filename: 'welcome.vue', id, scoped: !!style.scoped })
    if (result.errors.length) throw new Error(String(result.errors[0]))
    return result.code
  }).join('\n')
  return { code: `${script.content}\n__welcome.__scopeId = ${JSON.stringify(id)};\nexport default __welcome;`, css }
}

/** 每次进入空会话重新读取固定文件，文件删除、编辑后下次进入即生效。 */
export async function readBotWelcome(botId: string): Promise<BotWelcomePage | null> {
  const bot = await findBot(botId)
  if (!bot) throw new Error(`找不到 Bot：${botId}`)
  const source = await readBotAsset(bot, 'welcome.vue')
  return source === null ? null : compileBotWelcome(source)
}
