import type { ImageToolOutput, ToolContext, ToolDefinition, ToolRegistry } from './types.js'
import { PARALLAX_PATHS } from '../../storage/paths.js'
import {
  CdpClient, DEFAULT_CDP_PORT, closePage, getVersion, launchBrowser, listPages, newPage, portAvailable,
  type CdpPage,
} from './browser/cdp.js'

/**
 * 浏览器通道（Chrome DevTools Protocol）：主 Agent 按组加载，Bot 按白名单分配。
 *
 * 与桌面截图+坐标的区别：元素有稳定的结构（role/名称/索引），操作走浏览器自身的输入管线，
 * 结果读页面状态而不是比对像素。只连本机回环端口；没有调试端口时可由 Parallax 拉起独立 profile
 * 的受控浏览器（`~/.parallax/browser/profile`），用户在里面登录一次即可长期复用。
 *
 * 所有工具共享 `browser` 独占组：同一批调用串行执行，避免点击与输入交错到不同页面状态上。
 */
export const BROWSER_EXCLUSIVE_GROUP = 'browser'

/** 会改变页面状态、使旧快照与旧截图失效的工具；Bot 调度器据此丢弃待发送的旧图片。 */
export const BROWSER_ACTION_TOOLS: ReadonlySet<string> = new Set([
  'browser_connect', 'browser_pages', 'browser_navigate', 'browser_click', 'browser_type', 'browser_wait', 'browser_eval',
])

interface BrowserState { port: number; client?: CdpClient }
const states = new Map<string, BrowserState>()

/** 会话清理时释放连接（浏览器进程保留，用户可能还要用）。 */
export function clearBrowserSession(sessionId: string): void {
  const state = states.get(sessionId)
  state?.client?.close()
  states.delete(sessionId)
}

function stateOf(ctx: ToolContext): BrowserState | undefined { return states.get(ctx.sessionId) }

function requireClient(ctx: ToolContext): CdpClient {
  const client = stateOf(ctx)?.client
  if (!client || client.isClosed) {
    throw new Error('还没有连接浏览器。请先调用 browser_connect；本机没有开启调试端口的浏览器时，传 launch: true 启动 Parallax 的受控浏览器')
  }
  return client
}

function optionalNumber(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${name} 必须在 ${min} 到 ${max} 之间（当前 ${String(value)}）`)
  return value
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve() }, ms)
    const aborted = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('任务已取消')) }
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

interface EvaluateResult<T> {
  result: { value?: T; type: string; description?: string }
  exceptionDetails?: { text?: string; exception?: { description?: string } }
}

async function evaluate<T = unknown>(client: CdpClient, expression: string, timeoutMs = 15_000): Promise<T> {
  const response = await client.send<EvaluateResult<T>>('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: true, timeout: timeoutMs,
  }, timeoutMs)
  if (response.exceptionDetails) {
    const description = response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? '页面脚本执行失败'
    throw new Error(description.split('\n')[0].slice(0, 300))
  }
  return response.result.value as T
}

// 只保存选择器路径和身份特征，不持有可能被框架替换的 DOM 引用；路径逐段穿过开放的 Shadow DOM。
const REFERENCE_JS = String.raw`
  const fingerprint = el => JSON.stringify([
    el.tagName, el.getAttribute('type'), el.getAttribute('role'), el.getAttribute('name'),
    el.getAttribute('aria-label'), el.getAttribute('href'), el.getAttribute('placeholder'),
    /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable ? '' : (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  ]);
  const selectorFor = el => {
    const root = el.getRootNode();
    const unique = s => root.querySelectorAll(s).length === 1;
    const parts = [];
    for (let node = el; node; node = node.parentElement) {
      if (node.id && unique('#' + CSS.escape(node.id))) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      let anchor = '';
      for (const key of ['data-testid', 'name', 'aria-label']) {
        const value = node.getAttribute(key);
        const candidate = node.localName + '[' + key + '=' + CSS.escape(value || '') + ']';
        if (value && unique(candidate)) { anchor = candidate; break; }
      }
      if (anchor) { parts.unshift(anchor); break; }
      const siblings = node.parentNode ? Array.from(node.parentNode.children).filter(n => n.localName === node.localName) : [node];
      parts.unshift(CSS.escape(node.localName) + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')');
    }
    return parts.join(' > ');
  };
  const referenceFor = el => {
    const path = [];
    for (let node = el; node;) {
      path.unshift(selectorFor(node));
      const root = node.getRootNode();
      node = root.host || null;
    }
    // 宿主文字会随影子树内容变化，只校验最终目标的身份。
    return { path, identity: fingerprint(el) };
  };
  const resolveReference = ref => {
    if (!ref) return null;
    let root = document;
    let el = null;
    for (let i = 0; i < ref.path.length; i++) {
      const matches = root.querySelectorAll(ref.path[i]);
      if (matches.length !== 1) return null;
      el = matches[0];
      if (i < ref.path.length - 1) { root = el.shadowRoot; if (!root) return null; }
    }
    return el && fingerprint(el) === ref.identity ? el : null;
  };
`

const VISIBLE_JS = String.raw`
  const visible = el => {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };
`

const RENDER_STATE_JS = `(() => {
  ${VISIBLE_JS}
  const roots = [document];
  let loading = 0;
  let signature = 2166136261;
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    loading += Array.from(root.querySelectorAll('.el-loading-mask,[class*="loading"],[aria-busy="true"],[role="progressbar"]')).filter(visible).length;
    const html = root === document ? document.body?.innerHTML || '' : root.innerHTML;
    // 只回传内容指纹，避免每轮把整页 HTML 通过 CDP 复制到主进程。
    for (let j = 0; j < html.length; j++) signature = Math.imul(signature ^ html.charCodeAt(j), 16777619);
  }
  // 内容与布局都参与采样，避免仅 readyState 就绪而 SPA 仍在更新。
  return { ready: document.readyState, loading, signature, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight };
})()`

async function waitForStable(client: CdpClient, signal: AbortSignal | undefined, timeoutMs: number, render: boolean, network: boolean, check?: string): Promise<void> {
  const start = Date.now()
  let stableSince = 0
  let previous = ''
  let loading: number | undefined
  let ready = '未知'
  let lastError = ''
  while (Date.now() - start < timeoutMs) {
    signal?.throwIfAborted()
    if (client.isClosed) throw new Error('浏览器调试连接已断开，请重新 browser_connect')
    try {
      let renderReady = true
      if (render) {
        const state = await evaluate<{ ready: string; loading: number; signature: number; width: number; height: number }>(client, RENDER_STATE_JS, Math.max(1, timeoutMs - (Date.now() - start)))
        ready = state.ready
        loading = state.loading
        const current = JSON.stringify(state)
        if (current !== previous) stableSince = 0
        previous = current
        renderReady = ready === 'complete' && loading === 0
      }
      const targetReady = !check || await evaluate<boolean>(client, check, Math.max(1, timeoutMs - (Date.now() - start)))
      const net = client.networkState
      const now = Date.now()
      if (renderReady && targetReady && (!network || net.pending === 0)) {
        if (!stableSince) stableSince = now
        if (now - Math.max(stableSince, network ? net.changedAt : 0) >= 500) return
      } else stableSince = 0
      lastError = ''
    } catch (error) {
      stableSince = 0
      lastError = error instanceof Error ? error.message : String(error)
    }
    await sleep(Math.min(100, Math.max(1, timeoutMs - (Date.now() - start))), signal)
  }
  throw new Error(`等待稳定超时（${timeoutMs}ms）：DOM=${ready}，可见 loading 元素=${loading ?? '未知'}，未完成请求=${client.networkState.pending}${check ? '，目标条件需同时满足' : ''}${lastError ? `，最近错误=${lastError}` : ''}。请重新 browser_snapshot，或调整等待条件/timeoutMs`)
}

/** 自动回执也等待渲染稳定，超时必须报告，避免把尚未就绪的页面当作成功。 */
async function settle(client: CdpClient, signal: AbortSignal | undefined, timeoutMs = 4_000): Promise<void> {
  await waitForStable(client, signal, timeoutMs, true, false)
}

function elementExpression(index: unknown, selector: unknown): string {
  if (typeof index === 'number') {
    if (!Number.isInteger(index) || index < 0 || index > 5000) throw new Error('index 必须是 browser_snapshot 给出的非负整数')
    return `(() => { ${REFERENCE_JS} return resolveReference(window.__parallaxReferences?.[${index}]); })()`
  }
  if (typeof selector === 'string' && selector.trim()) return `document.querySelector(${JSON.stringify(selector)})`
  throw new Error('需要提供 index（来自 browser_snapshot）或 selector（CSS 选择器）')
}

interface ElementBox { x: number; y: number; width: number; height: number; label: string; tag: string }

async function elementBox(client: CdpClient, index: unknown, selector: unknown, input?: { clear: boolean }): Promise<ElementBox & { selected: boolean }> {
  const expression = `(async () => {
    ${VISIBLE_JS}
    const fail = reason => { throw new Error(reason + '；请重新 browser_snapshot 或改用 selector，等待遮罩/动画结束后重试'); };
    const el = ${elementExpression(index, selector)};
    if (!el || !el.isConnected) fail('目标已不存在或编号对应的元素身份已变化');
    if (!visible(el)) fail('目标不可见（CSS、opacity 或尺寸小于 2px）');
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // 后台页的 rAF 可能暂停，限时退出并清理，不能让一次检查挂住整个工具调用。
    const rect = await new Promise((resolve, reject) => {
      let frame = 0;
      const timer = setTimeout(() => { cancelAnimationFrame(frame); reject(new Error('元素稳定性检查超时；请重新 browser_snapshot 或改用 selector，并确认页面可渲染')); }, 2000);
      frame = requestAnimationFrame(() => {
        const first = el.getBoundingClientRect();
        frame = requestAnimationFrame(() => {
          clearTimeout(timer);
          const second = el.getBoundingClientRect();
          if (['x', 'y', 'width', 'height'].some(key => first[key] !== second[key])) reject(new Error('目标位置或尺寸仍在变化；请等待动画结束后重新 browser_snapshot 或改用 selector'));
          else resolve(second);
        });
      });
    });
    if (!el.isConnected || ${elementExpression(index, selector)} !== el) fail('检查期间目标被重新渲染');
    if (!visible(el)) fail('目标在检查期间变为不可见');
    if (el.disabled === true || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') fail('目标处于禁用状态');
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    const contains = (parent, child) => {
      for (let node = child; node; node = node.parentElement || node.getRootNode().host) if (node === parent) return true;
      return false;
    };
    if (!hit || !(contains(el, hit) || contains(hit, el))) fail(hit ? '目标被 <' + hit.localName + '>「' + (hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60) + '」遮挡' : '目标中心点不在可命中的视口内');
    let selected = false;
    ${input ? `
    if (!(el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button','submit','reset','checkbox','radio','file','hidden','image','range','color'].includes(el.type)) || el.isContentEditable)) fail('目标不是可编辑输入元素');
    if (el.readOnly === true) fail('目标输入框为只读');
    el.focus();
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active !== el && !contains(el, active)) fail('目标无法获得输入焦点');
    if (${input.clear} && typeof el.select === 'function' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) { el.select(); selected = true; }
    ` : ''}
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    return { x, y, width: rect.width, height: rect.height, label, tag: el.tagName.toLowerCase(), selected };
  })()`
  return evaluate<ElementBox & { selected: boolean }>(client, expression)
}

interface SnapshotItem { idx: number; role: string; label: string; value?: string; checked?: boolean; disabled?: boolean; password?: boolean }
interface SnapshotResult { title: string; url: string; scroll: { x: number; y: number; height: number }; items: SnapshotItem[]; more: boolean }

const SNAPSHOT_JS = `(() => {
  ${REFERENCE_JS}
  const SEL = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],[role="option"],[role="switch"],[contenteditable="true"],[onclick]';
  const all = [];
  const walk = root => {
    for (const el of root.querySelectorAll(SEL)) all.push(el);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) walk(host.shadowRoot);
  };
  walk((SCOPE) || document);
  const items = [];
  const keep = [];
  for (const el of all) {
    if (items.length >= 150) break;
    if (!el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.labels && el.labels[0] && el.labels[0].innerText) || (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? '' : el.innerText) || el.value || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    const tag = el.tagName;
    let role = el.getAttribute('role');
    if (!role) {
      if (tag === 'A') role = 'link';
      else if (tag === 'BUTTON') role = 'button';
      else if (tag === 'SELECT') role = 'combobox';
      else if (tag === 'TEXTAREA') role = 'textbox';
      else if (tag === 'INPUT') role = ({ checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', file: 'file' })[el.type] || 'textbox';
      else if (el.isContentEditable) role = 'textbox';
      else role = tag.toLowerCase();
    }
    const item = { idx: items.length, role, label };
    if (el.type === 'password') item.password = true;
    if (typeof el.value === 'string' && el.value && (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['checkbox', 'radio', 'file', 'submit', 'button'].includes(el.type)))) item.value = el.value.slice(0, 40);
    if (el.type === 'checkbox' || el.type === 'radio' || role === 'checkbox' || role === 'switch') item.checked = !!el.checked || el.getAttribute('aria-checked') === 'true';
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
    items.push(item);
    keep.push(referenceFor(el));
  }
  window.__parallaxReferences = keep;
  return {
    title: document.title,
    url: location.href,
    scroll: { x: scrollX, y: scrollY, height: document.documentElement.scrollHeight },
    items,
    more: all.length > items.length,
  };
})()`

function formatSnapshot(data: SnapshotResult): string {
  const lines = [`页面「${data.title || '(无标题)'}」 ${data.url}`]
  lines.push(`滚动 y=${Math.round(data.scroll.y)}｜页面高度 ${Math.round(data.scroll.height)}`)
  for (const item of data.items) {
    const parts = [`#${item.idx}`, item.role]
    if (item.label) parts.push(JSON.stringify(item.label))
    if (item.value !== undefined) parts.push(`value=${JSON.stringify(item.value)}`)
    if (item.checked !== undefined) parts.push(item.checked ? '✓已选' : '未选')
    if (item.password) parts.push('密码框')
    if (item.disabled) parts.push('禁用')
    lines.push(parts.join(' '))
  }
  if (!data.items.length) lines.push('（当前视野内没有可交互元素：可能页面未加载完，或需要滚动/等待）')
  if (data.more) lines.push('（还有更多元素没有列出；滚动或传 scope 缩小范围后再 snapshot）')
  return lines.join('\n')
}

async function snapshot(client: CdpClient, scope?: string): Promise<string> {
  const root = typeof scope === 'string' && scope.trim() ? `document.querySelector(${JSON.stringify(scope)})` : 'document'
  return formatSnapshot(await evaluate<SnapshotResult>(client, SNAPSHOT_JS.replace('SCOPE', () => root)))
}

function observeParam() {
  return { type: 'boolean', description: '操作后是否自动返回最新页面结构，默认 true' }
}

function targetParams(): Record<string, unknown> {
  return {
    index: { type: 'number', description: 'browser_snapshot 里的 #编号' },
    selector: { type: 'string', description: 'CSS 选择器（给定 index 时不用）' },
    observe: observeParam(),
  }
}

async function connectPage(ctx: ToolContext, port: number, page: CdpPage): Promise<CdpClient> {
  const previous = stateOf(ctx)
  previous?.client?.close()
  const client = await CdpClient.connect(port, page)
  states.set(ctx.sessionId, { port, client })
  return client
}

function pageList(pages: CdpPage[]): Array<{ id: string; title: string; url: string }> {
  return pages.slice(0, 20).map(item => ({ id: item.id, title: item.title, url: item.url }))
}

function browserTool(name: string, description: string, parameters: Record<string, unknown>, work: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>): ToolDefinition {
  return {
    name, description, parameters, exclusiveGroup: BROWSER_EXCLUSIVE_GROUP, lazy: true, summary: description,
    execute: (args, ctx) => work(args, ctx),
  }
}

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })

export const browserTools: ToolDefinition[] = [
  browserTool('browser_connect', '连接本机开启调试端口的浏览器（默认 9222），返回页面清单。没有调试端口时传 launch: true 启动 Parallax 的受控浏览器（独立 profile，可登录一次长期复用）。', object({
    port: { type: 'number', minimum: 1, maximum: 65535 },
    launch: { type: 'boolean', description: '没有调试端口时自动启动受控浏览器' },
    pageId: { type: 'string', description: '要操作的页面 id；缺省用第一个页面' },
  }), async (args, ctx) => {
    const port = optionalNumber(args.port, 'port', 1, 65535) ?? DEFAULT_CDP_PORT
    if (args.launch === true) await launchBrowser(port)
    if (!(await portAvailable(port))) {
      throw new Error([
        `端口 ${port} 上没有开启调试的浏览器。`,
        '已经打开的日常浏览器无法中途开启调试（Chrome 136 起还要求配合非默认的 --user-data-dir），必须从一开始就带调试参数启动。',
        '推荐做法：传 launch: true，让 Parallax 启动受控浏览器（独立 profile，也可以先在设置页「浏览器」里打开并登录）；',
        `手动启动等价于：chrome.exe --remote-debugging-port=${port} --user-data-dir="${PARALLAX_PATHS.browserProfileDir}"`,
      ].join(''))
    }
    const version = await getVersion(port)
    let pages = await listPages(port)
    if (!pages.length) {
      await newPage(port, 'about:blank')
      pages = await listPages(port)
    }
    const wanted = typeof args.pageId === 'string' ? args.pageId : undefined
    const page = (wanted && pages.find(item => item.id === wanted)) || pages[0]
    if (!page) throw new Error('没有可操作的页面')
    await connectPage(ctx, port, page)
    return {
      browser: version.browser,
      port,
      current: { id: page.id, title: page.title, url: page.url },
      pages: pageList(pages),
      hint: '接下来用 browser_snapshot 查看页面结构，用 #编号 点击或输入',
    }
  }),

  browserTool('browser_pages', '列出、切换或关闭浏览器标签页。', object({
    action: { type: 'string', enum: ['list', 'switch', 'close'] },
    pageId: { type: 'string' },
  }, ['action']), async (args, ctx) => {
    const port = stateOf(ctx)?.port ?? DEFAULT_CDP_PORT
    if (!(await portAvailable(port))) throw new Error(`端口 ${port} 上没有开启调试的浏览器，请先 browser_connect`)
    const action = args.action
    const pages = await listPages(port)
    if (action === 'list') return { port, pages: pageList(pages), current: stateOf(ctx)?.client?.targetId ?? null }
    const pageId = typeof args.pageId === 'string' ? args.pageId : ''
    if (!pageId) throw new Error('switch / close 需要 pageId')
    const page = pages.find(item => item.id === pageId)
    if (!page) throw new Error(`找不到页面 ${pageId}，请重新 browser_pages list`)
    if (action === 'switch') {
      await connectPage(ctx, port, page)
      return { switched: { id: page.id, title: page.title, url: page.url } }
    }
    await closePage(port, pageId)
    if (stateOf(ctx)?.client?.targetId === pageId) {
      stateOf(ctx)?.client?.close()
      const state = stateOf(ctx)
      if (state) state.client = undefined
    }
    return { closed: pageId, pages: pageList(await listPages(port)) }
  }),

  browserTool('browser_navigate', '让当前页面跳转到指定 URL；newPage 为 true 时新开标签页并切过去。', object({
    url: { type: 'string' },
    newPage: { type: 'boolean' },
    observe: observeParam(),
  }, ['url']), async (args, ctx) => {
    if (typeof args.url !== 'string' || !args.url.trim()) throw new Error('url 不能为空')
    const url = args.url.trim()
    if (!/^(https?:|file:|about:)/i.test(url)) throw new Error('只支持 http/https/file/about 地址')
    let client = requireClient(ctx)
    if (args.newPage === true) {
      const page = await newPage(client.port, url)
      client = await connectPage(ctx, client.port, page)
    } else {
      await client.send('Page.navigate', { url })
    }
    await settle(client, ctx.signal)
    const summary = await evaluate<{ title: string; url: string }>(client, '({ title: document.title, url: location.href })').catch(() => ({ title: '', url }))
    const text = `已打开「${summary.title || '(无标题)'}」 ${summary.url}`
    if (args.observe === false) return text
    return `${text}\n${await snapshot(client)}`
  }),

  browserTool('browser_snapshot', '读取当前页面的可交互元素清单（#编号 + 角色 + 名称），是点击与输入的依据。', object({
    scope: { type: 'string', description: '只看某个 CSS 容器内部' },
  }), async (args, ctx) => {
    const client = requireClient(ctx)
    return snapshot(client, typeof args.scope === 'string' ? args.scope : undefined)
  }),

  browserTool('browser_click', '点击页面元素（按 snapshot 的 #编号或 CSS 选择器），使用真实鼠标事件。', object({
    ...targetParams(),
    button: { type: 'string', enum: ['left', 'right', 'middle'] },
  }), async (args, ctx) => {
    const client = requireClient(ctx)
    const box = await elementBox(client, args.index, args.selector)
    const button = args.button === 'right' ? 'right' : args.button === 'middle' ? 'middle' : 'left'
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none' })
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button, clickCount: 1 })
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button, clickCount: 1 })
    await settle(client, ctx.signal)
    const summary = await evaluate<{ title: string; url: string }>(client, '({ title: document.title, url: location.href })').catch(() => ({ title: '', url: '' }))
    const text = `已点击 <${box.tag}>「${box.label}」；现在「${summary.title || '(无标题)'}」 ${summary.url}`
    if (args.observe === false) return text
    return `${text}\n${await snapshot(client)}`
  }),

  browserTool('browser_type', '在输入框中输入文本（默认先清空）；submit 为 true 时按回车。完成后自动返回最新页面结构。', object({
    ...targetParams(),
    text: { type: 'string' },
    clear: { type: 'boolean', description: '先清空原内容，默认 true' },
    submit: { type: 'boolean' },
  }, ['text']), async (args, ctx) => {
    if (typeof args.text !== 'string') throw new Error('text 必须是字符串')
    const client = requireClient(ctx)
    const clear = args.clear !== false
    const focused = await elementBox(client, args.index, args.selector, { clear })
    if (clear && !focused.selected) {
      // contenteditable 等不支持 select() 的元素用 Ctrl+A 全选
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    }
    if (args.text) await client.send('Input.insertText', { text: args.text })
    if (args.submit === true) {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    }
    await settle(client, ctx.signal)
    const text = `已在 <${focused.tag}> 中输入 ${args.text.length} 个字符${args.submit === true ? '并回车' : ''}`
    if (args.observe === false) return text
    return `${text}\n${await snapshot(client)}`
  }),

  browserTool('browser_read', '读取页面文本（默认整个页面正文），或某个元素的文本/输入值。', object({
    index: { type: 'number' },
    selector: { type: 'string' },
    maxChars: { type: 'number', minimum: 100, maximum: 20000 },
  }), async (args, ctx) => {
    const client = requireClient(ctx)
    const maxChars = optionalNumber(args.maxChars, 'maxChars', 100, 20000) ?? 4000
    const hasTarget = typeof args.index === 'number' || typeof args.selector === 'string'
    const expression = hasTarget
      ? `(() => { const el = ${elementExpression(args.index, args.selector)}; if (!el || !el.isConnected) return null; if (typeof el.value === 'string' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return el.value; return el.innerText || el.textContent || ''; })()`
      : 'document.body ? document.body.innerText : ""'
    const content = await evaluate<string | null>(client, expression)
    if (content === null) throw new Error('目标元素不存在，请重新 browser_snapshot')
    const truncated = content.length > maxChars
    return `${content.slice(0, maxChars)}${truncated ? `\n…（已截断，原文 ${content.length} 字）` : ''}`
  }),

  browserTool('browser_wait', '等待元素、编号或文本出现；可选 settled / networkIdle 等待连续 500ms 稳定。组合条件须同时满足，超时返回失败说明。', object({
    index: { type: 'number' },
    selector: { type: 'string' },
    text: { type: 'string', description: '页面正文包含这段文字' },
    settled: { type: 'boolean', description: '等待 DOM complete、无可见 loading 元素且内容/布局连续 500ms 稳定' },
    networkIdle: { type: 'boolean', description: '等待当前页面 CDP 连接观察到的未完成请求为 0，并持续空闲 500ms；长轮询或 SSE 可能导致超时' },
    timeoutMs: { type: 'number', minimum: 200, maximum: 30000 },
  }), async (args, ctx) => {
    const client = requireClient(ctx)
    const timeoutMs = optionalNumber(args.timeoutMs, 'timeoutMs', 200, 30000) ?? 5_000
    let check: string | undefined
    if (typeof args.text === 'string' && args.text) check = `document.body ? document.body.innerText.includes(${JSON.stringify(args.text)}) : false`
    else if (typeof args.index === 'number') check = `!!(${elementExpression(args.index, args.selector)})`
    else if (typeof args.selector === 'string' && args.selector.trim()) check = `!!document.querySelector(${JSON.stringify(args.selector)})`
    else if (args.settled !== true && args.networkIdle !== true) throw new Error('至少提供 index、selector、text、settled: true 或 networkIdle: true 之一')
    if (args.settled === true || args.networkIdle === true) {
      await waitForStable(client, ctx.signal, timeoutMs, args.settled === true, args.networkIdle === true, check)
      return '已等到页面稳定（连续 500ms 满足指定条件）'
    }
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      try {
        if (await evaluate<boolean>(client, check!)) return `已等到（${Date.now() - start}ms）`
      } catch { /* 页面跳转中，继续等 */ }
      await sleep(150, ctx.signal)
    }
    return `等待超时（${timeoutMs}ms）：目标没有出现。可以重新 browser_snapshot 看当前页面状态`
  }),

  browserTool('browser_screenshot', '截取当前页面或指定元素，返回图片。', object({
    index: { type: 'number' },
    selector: { type: 'string' },
    fullPage: { type: 'boolean', description: '截整页而不是当前视口' },
    maxWidth: { type: 'number', minimum: 320, maximum: 2560 },
  }), async (args, ctx) => {
    const client = requireClient(ctx)
    const maxWidth = optionalNumber(args.maxWidth, 'maxWidth', 320, 2560) ?? 1400
    const hasTarget = typeof args.index === 'number' || typeof args.selector === 'string'
    let clip: { x: number; y: number; width: number; height: number } | undefined
    if (hasTarget) {
      const box = await evaluate<{ x: number; y: number; width: number; height: number } | null>(client, `(() => {
        const el = ${elementExpression(args.index, args.selector)};
        if (!el || !el.isConnected) return null;
        const rect = el.getBoundingClientRect();
        return { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height };
      })()`)
      if (!box || box.width < 2 || box.height < 2) throw new Error('目标元素不存在或不可见，请重新 browser_snapshot')
      clip = box
    } else if (args.fullPage === true) {
      const metrics = await client.send<{ cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } }>('Page.getLayoutMetrics')
      const size = metrics.cssContentSize ?? metrics.contentSize
      if (size) clip = { x: 0, y: 0, width: Math.max(1, size.width), height: Math.min(4000, Math.max(1, size.height)) }
      else clip = { x: 0, y: 0, width: maxWidth, height: 4000 }
    }
    const scale = clip ? Math.min(1, maxWidth / Math.max(1, clip.width)) : 1
    const result = await client.send<{ data: string }>('Page.captureScreenshot', {
      format: 'jpeg', quality: 70,
      ...(clip ? { clip: { ...clip, scale }, captureBeyondViewport: true } : {}),
    })
    const summary = await evaluate<{ title: string; url: string }>(client, '({ title: document.title, url: location.href })').catch(() => ({ title: '', url: '' }))
    const sizeText = clip ? `区域 ${Math.round(clip.width)}×${Math.round(clip.height)}（缩放 ${scale.toFixed(2)}）` : '当前视口'
    const output: ImageToolOutput = {
      text: `[浏览器截图]「${summary.title || '(无标题)'}」 ${summary.url}｜${sizeText}${clip && clip.height >= 4000 ? '｜页面过高已截断' : ''}`,
      image: { mediaType: 'image/jpeg', data: result.data },
    }
    return output
  }),

  browserTool('browser_eval', '在页面中执行 JavaScript 并返回结果（兜底手段：用于读取数据或页面不支持常规操作时）。', object({
    expression: { type: 'string' },
  }, ['expression']), async (args, ctx) => {
    if (typeof args.expression !== 'string' || !args.expression.trim()) throw new Error('expression 不能为空')
    const client = requireClient(ctx)
    const value = await evaluate<unknown>(client, args.expression)
    let text: string
    try { text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value) } catch { text = String(value) }
    return text.length > 8000 ? `${text.slice(0, 8000)}…（已截断）` : text
  }),
]

export const BROWSER_TOOL_NAMES: readonly string[] = browserTools.map(tool => tool.name)

export function registerBrowserTools(registry: ToolRegistry): void {
  registry.registerGroup('browser', '启动并操作自动化浏览器；先 browser_connect({launch: true})，再导航、查看结构、点击或输入', browserTools)
}
