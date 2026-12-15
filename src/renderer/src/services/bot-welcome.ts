import vueRuntime from 'vue/dist/vue.esm-browser.prod.js?raw'
import themeTokens from '../styles/tokens.css?raw'
import type { BotWelcomePage } from '@shared/bot-protocol'

/** Chromium 的计算样式不枚举自定义属性，名称从唯一 token 源提取，值在宿主元素上求解。 */
export const welcomeTokenNames = [...new Set([...themeTokens.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]))]

/** 代码和样式均编码进 data URL / JSON，用户内容不会提前闭合宿主的 script/style 标签。 */
function moduleUrl(code: string): string {
  const bytes = new TextEncoder().encode(code)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:text/javascript;base64,${btoa(binary)}`
}

export function welcomeDocument(page: BotWelcomePage): string {
  const imports = JSON.stringify({ imports: { vue: moduleUrl(vueRuntime) } })
  const css = JSON.stringify(page.css).replace(/</g, '\\u003c')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<style>
html, body { margin: 0; background: var(--summon-card-bg); color: var(--ink); font-family: var(--font-ui); font-size: 14px; }
* { box-sizing: border-box; } button, input, textarea, select { font: inherit; }
#app { display: flow-root; overflow-wrap: anywhere; }
</style><script type="importmap">${imports}</script></head><body><div id="app"></div>
<script type="module">
import { createApp, reactive, nextTick } from 'vue';
const send = (type, value) => parent.postMessage({ channel: 'parallax-welcome', type, value }, '*');
const fail = error => send('error', String(error?.message || error));
window.addEventListener('error', event => fail(event.error || event.message));
window.addEventListener('unhandledrejection', event => fail(event.reason));
const bot = reactive({});
let mounted = false;
window.addEventListener('message', async event => {
  if (event.source !== parent || event.data?.channel !== 'parallax-welcome' || event.data.type !== 'init') return;
  const { tokens, theme, bot: card } = event.data.value;
  for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty(key, value);
  document.documentElement.dataset.theme = theme;
  Object.assign(bot, card);
  if (mounted) return;
  mounted = true;
  try {
    const style = document.createElement('style'); style.textContent = ${css}; document.head.append(style);
    const { default: component } = await import(${JSON.stringify(moduleUrl(page.code))});
    const app = createApp(component, {
      bot,
      onFill: text => send('fill', text),
      onSend: text => send('send', text),
    });
    app.config.errorHandler = fail;
    app.mount('#app');
    await nextTick();
    const measure = () => send('height', document.getElementById('app').getBoundingClientRect().height);
    new ResizeObserver(measure).observe(document.getElementById('app'));
    measure(); send('ready');
  } catch (error) { fail(error); }
});
send('loaded');
</script></body></html>`
}
