import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { PARALLAX_PATHS } from '../../../storage/paths.js'

/**
 * Chrome DevTools Protocol 客户端。
 *
 * 只连回环地址：本机浏览器开 `--remote-debugging-port` 后，主进程直接走页面级 WebSocket，
 * 不经过任何外部服务。页面级会话足够 `Page`/`Runtime`/`Input`/`DOM` 这些操作，
 * 新建/关闭标签页走 HTTP 端点（`/json/new`、`/json/close`），避免再维护一条浏览器级连接。
 */
export const DEFAULT_CDP_PORT = 9222
const COMMAND_TIMEOUT_MS = 15_000
const CONNECT_TIMEOUT_MS = 8_000
const HTTP_TIMEOUT_MS = 3_000

export interface CdpPage { id: string; title: string; url: string; type: string; wsUrl: string }
interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

function endpoint(port: number, path: string): string {
  return `http://127.0.0.1:${port}${path}`
}

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`调试端口返回 ${response.status}`)
  return response.json()
}

function toPage(value: unknown): CdpPage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  if (item.type !== 'page') return undefined
  const wsUrl = typeof item.webSocketDebuggerUrl === 'string' ? item.webSocketDebuggerUrl : ''
  if (!wsUrl) return undefined
  return {
    id: String(item.id ?? ''),
    title: typeof item.title === 'string' ? item.title : '',
    url: typeof item.url === 'string' ? item.url : '',
    type: 'page',
    wsUrl,
  }
}

/** 列出可操作的页面（过滤掉后台 service worker / iframe 等目标）。 */
export async function listPages(port: number): Promise<CdpPage[]> {
  const data = await getJson(endpoint(port, '/json/list'))
  if (!Array.isArray(data)) return []
  return data.map(toPage).filter((item): item is CdpPage => Boolean(item))
}

export async function getVersion(port: number): Promise<{ browser: string; protocolVersion: string }> {
  const data = await getJson(endpoint(port, '/json/version')) as Record<string, unknown>
  return {
    browser: typeof data.Browser === 'string' ? data.Browser : '',
    protocolVersion: typeof data['Protocol-Version'] === 'string' ? data['Protocol-Version'] : '',
  }
}

/** 新建标签页。Chrome 111+ 要求 PUT；老版本用 GET 兜底。 */
export async function newPage(port: number, url: string): Promise<CdpPage> {
  const path = `/json/new?${encodeURIComponent(url)}`
  for (const method of ['PUT', 'GET'] as const) {
    try {
      const page = toPage(await getJson(endpoint(port, path), { method }))
      if (page) return page
    } catch { /* 换下一个方法 */ }
  }
  // 新建失败时退回已有页面，避免整条链路断掉
  const pages = await listPages(port)
  if (pages[0]) return pages[0]
  throw new Error('无法新建标签页')
}

export async function closePage(port: number, id: string): Promise<void> {
  await getJson(endpoint(port, `/json/close/${encodeURIComponent(id)}`))
}

/** 等调试端口就绪；启动浏览器后需要几百毫秒到几秒。 */
export async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      await getVersion(port)
      return true
    } catch {
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }
  return false
}

export async function portAvailable(port: number): Promise<boolean> {
  try { await getVersion(port); return true } catch { return false }
}

/** 本机已安装的 Chromium 内核浏览器；Edge 在 Windows 上必然存在，作为兜底。 */
export function findBrowserExecutable(): string | undefined {
  const candidates = [
    process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['LOCALAPPDATA'] && join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((item): item is string => Boolean(item))
  return candidates.find(item => existsSync(item))
}

/**
 * 启动 Parallax 自己的浏览器实例：独立持久化 profile（`~/.parallax/browser/profile`），
 * 用户在里登录一次即可长期复用；不碰用户日常浏览器的配置与登录态。
 */
export async function launchBrowser(port: number): Promise<{ executable: string; profileDir: string }> {
  if (process.platform !== 'win32') throw new Error('受控浏览器启动目前只支持 Windows')
  const executable = findBrowserExecutable()
  if (!executable) throw new Error('找不到 Chrome 或 Edge，请手动用 --remote-debugging-port 启动浏览器')
  if (await portAvailable(port)) return { executable, profileDir: PARALLAX_PATHS.browserProfileDir }
  await mkdir(PARALLAX_PATHS.browserProfileDir, { recursive: true })
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${PARALLAX_PATHS.browserProfileDir}`,
    // 新版 Chrome 的 HTTPS-First（含平衡模式）会把 http:// 导航强制升级成 https://。
    // 内网系统经常只配好 HTTP（HTTPS 证书不匹配或 nginx 直接 403），升级后用户与 Bot 都进不去。
    // 这四个 feature 缺一不可：只用过的 profile 里可能残留旧的 HTTPS-First 状态，
    // 只关 Balanced 那一项仍然会升级。HTTPS 站点本身不受影响，只是不再自动改写 http 地址。
    '--disable-features=HttpsFirstModeV2,HttpsFirstBalancedMode,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    'about:blank',
  ]
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: false })
  child.unref()
  const ready = await waitForPort(port, 20_000)
  if (!ready) throw new Error(`浏览器已启动但调试端口 ${port} 未就绪：可能已有使用同一 profile 的实例在运行且未开调试，请关闭该浏览器后重试`)
  return { executable, profileDir: PARALLAX_PATHS.browserProfileDir }
}

/**
 * 唤起已在运行的受控浏览器：同一个 user-data-dir 的实例会把新参数转发给自己并打开新标签页，
 * 窗口随之回到前台。用于设置页「打开自动化浏览器」按钮，不用于 Agent 工具（避免每次连接都开新页）。
 */
export function surfaceBrowser(): boolean {
  const executable = findBrowserExecutable()
  if (!executable) return false
  const child = spawn(executable, [`--user-data-dir=${PARALLAX_PATHS.browserProfileDir}`, 'about:blank'], { detached: true, stdio: 'ignore', windowsHide: false })
  child.unref()
  return true
}

/** 页面级 WebSocket 会话；命令按 id 复用同一条连接。 */
export class CdpClient {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false
  private readonly requests = new Set<string>()
  private networkChangedAt = Date.now()

  private constructor(
    readonly port: number,
    readonly targetId: string,
    private readonly socket: WebSocket,
  ) {
    socket.addEventListener('message', event => this.onMessage(event.data))
    socket.addEventListener('close', () => this.onClosed('浏览器调试连接已断开，请重新 browser_connect'))
    socket.addEventListener('error', () => this.onClosed('浏览器调试连接出错，请重新 browser_connect'))
  }

  static async connect(port: number, page: CdpPage): Promise<CdpClient> {
    if (!/^ws:\/\/(127\.0\.0\.1|localhost):\d+\//.test(page.wsUrl)) throw new Error('调试地址不在本机回环地址，已拒绝连接')
    const socket = new WebSocket(page.wsUrl)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error('连接浏览器调试通道超时')) }, CONNECT_TIMEOUT_MS)
      socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接浏览器调试通道')) }, { once: true })
    })
    const client = new CdpClient(port, page.id, socket)
    // 在交还连接之前启用，避免到等待时才监听而漏掉导航或点击发出的请求。
    try {
      await client.send('Network.enable')
      return client
    } catch (error) {
      client.close()
      throw error
    }
  }

  get isClosed(): boolean { return this.closed }

  get networkState(): { pending: number; changedAt: number } {
    return { pending: this.requests.size, changedAt: this.networkChangedAt }
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new Error('浏览器调试连接已断开，请重新 browser_connect'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`浏览器命令超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close(): void {
    if (this.closed) return
    this.onClosed('浏览器调试连接已关闭')
    try { this.socket.close() } catch { /* 已断开 */ }
  }

  private onMessage(raw: unknown): void {
    if (this.closed || typeof raw !== 'string') return
    let data: { id?: unknown; method?: string; params?: { requestId?: string; type?: string }; result?: unknown; error?: { message?: string } }
    try { data = JSON.parse(raw) as typeof data } catch { return }
    if (typeof data.id !== 'number' && data.params?.requestId) {
      const id = data.params.requestId
      if (data.method === 'Network.requestWillBeSent' && data.params.type !== 'WebSocket') {
        // 重定向沿用 requestId，集合计数不会重复累加。
        this.requests.add(id)
        this.networkChangedAt = Date.now()
      } else if (data.method === 'Network.loadingFinished' || data.method === 'Network.loadingFailed') {
        this.requests.delete(id)
        this.networkChangedAt = Date.now()
      }
      return
    }
    if (typeof data.id !== 'number') return
    const pending = this.pending.get(data.id)
    if (!pending) return
    this.pending.delete(data.id)
    clearTimeout(pending.timer)
    if (data.error) pending.reject(new Error(data.error.message ?? '浏览器命令失败'))
    else pending.resolve(data.result)
  }

  private onClosed(message: string): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
    this.pending.clear()
    // 事件跟随页面连接存活，无额外的临时监听器；断开时一起释放。
    this.requests.clear()
  }
}
