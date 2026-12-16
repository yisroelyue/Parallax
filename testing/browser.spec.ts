import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { browserTools, clearBrowserSession } from '../src/main/agent-runtime/tools/browser-tools'
import { CdpClient, findBrowserExecutable, listPages, waitForPort } from '../src/main/agent-runtime/tools/browser/cdp'

// 使用真实 Chromium 和本地页面验证输入管线，不启动应用或接触用户浏览器 profile。
test('浏览器稳定性：真实 CDP 回归', { timeout: 60_000 }, async t => {
  const executable = process.env.PARALLAX_TEST_BROWSER || findBrowserExecutable()
  assert.ok(executable, '需安装 Chrome / Edge，或设置 PARALLAX_TEST_BROWSER')
  const profile = await mkdtemp(join(tmpdir(), 'parallax-browser-test-'))
  const server = createServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => res.end('完成'), 450)
    } else if (req.url === '/hold') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: waiting\n\n')
    } else if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/slow' }).end()
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<!doctype html><title>浏览器测试</title><body></body>')
    }
  })
  const portProbe = createTcpServer()
  await new Promise<void>(resolve => portProbe.listen(0, '127.0.0.1', resolve))
  const address = portProbe.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port
  await new Promise<void>(resolve => portProbe.close(() => resolve()))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const httpAddress = server.address()
  assert.ok(httpAddress && typeof httpAddress === 'object')
  const origin = `http://127.0.0.1:${httpAddress.port}`
  const child = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--in-process-gpu',
    ...(process.env.PARALLAX_TEST_BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    '--disable-background-networking', '--disable-renderer-backgrounding',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let browserLog = ''
  child.stderr.on('data', chunk => { browserLog = (browserLog + String(chunk)).slice(-4000) })
  const ctx = { sessionId: 'browser-regression', requestId: 'browser-regression' }
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const tool = browserTools.find(item => item.name === `browser_${name}`)
    assert.ok(tool?.execute)
    try { return await tool.execute(args, ctx) }
    catch (error) { throw new Error(`browser_${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
  }
  const js = (expression: string) => call('eval', { expression })
  const reset = (html: string) => js(`document.body.innerHTML = ${JSON.stringify(html)}`)
  const snapshot = () => call('snapshot')
  try {
    assert.equal(await waitForPort(port, 10_000), true)
    await call('connect', { port })
    await call('navigate', { url: origin, observe: false })

    await t.test('工具边界和回环地址限制保持', async () => {
      assert.equal(browserTools.length, 10)
      assert.ok(browserTools.every(tool => !tool.botOnly && tool.lazy === true && tool.exclusiveGroup === 'browser'))
      await assert.rejects(CdpClient.connect(port, { id: 'x', title: '', url: '', type: 'page', wsUrl: 'ws://example.com:9222/page/x' }), /回环/)
    })

    await t.test('编号在 id、结构路径和开放影子树重渲染后仍能寻址', async () => {
      await reset('<button id="save"><span>保存</span></button><section><button>下一步</button></section><div id="host"></div>')
      await js('document.querySelector("#host").attachShadow({mode:"open"}).innerHTML = \'<button>影子按钮</button>\'')
      await snapshot()
      await js('document.querySelector("#save").outerHTML = \'<button id="save"><span>保存</span></button>\'; document.querySelector("section").innerHTML = \'<button>下一步</button>\'; document.querySelector("#host").shadowRoot.innerHTML = \'<button>影子按钮</button>\'')
      for (const index of [0, 1, 2]) await call('click', { index, observe: false })
      await js('document.querySelector("section").innerHTML = \'<button>删除</button>\'')
      await assert.rejects(call('click', { index: 1, observe: false }), /身份已变化.*browser_snapshot/)
      await call('wait', { index: 0 })
      assert.equal(await call('read', { index: 0 }), '保存')
    })

    await t.test('遮挡阻止点击与输入，错误描述遮挡者；子 span 可命中', async () => {
      await reset('<button id="target"><span>确认</span></button><input id="entry"><div id="cover" style="position:fixed;inset:0;z-index:10;background:white">加载遮罩</div>')
      await assert.rejects(call('click', { selector: '#target', observe: false }), /<div>.*加载遮罩.*遮挡/)
      await assert.rejects(call('type', { selector: '#entry', text: '误输入', observe: false }), /遮挡/)
      assert.equal(await js('document.querySelector("#entry").value'), '')
      await js('document.querySelector("#cover").remove()')
      await call('click', { selector: '#target', observe: false })
      await snapshot()
      await js('document.querySelector("#entry").outerHTML = \'<input id="entry">\'')
      await call('type', { index: 1, text: '正确输入', observe: false })
      assert.equal(await js('document.querySelector("#entry").value'), '正确输入')
    })

    await t.test('隐藏、禁用、只读及运动中的元素均拒绝操作', async () => {
      await reset('<button id="target">确认</button><input id="entry" readonly>')
      for (const attribute of ['disabled', 'aria-disabled="true"', 'style="opacity:0"', 'style="width:1px;height:1px;padding:0;border:0"']) {
        await reset(`<button id="target" ${attribute}>确认</button>`)
        await assert.rejects(call('click', { selector: '#target', observe: false }), /禁用|不可见/)
      }
      await reset('<input id="entry" readonly>')
      await assert.rejects(call('type', { selector: '#entry', text: 'x', observe: false }), /只读/)
      await reset('<button id="target">确认</button>')
      await js('window.move = true; window.step = 0; (function tick(){ if (!window.move) return; document.querySelector("#target").style.transform = "translateX(" + (++window.step % 100) + "px)"; requestAnimationFrame(tick); })()')
      try { await assert.rejects(call('click', { selector: '#target', observe: false }), /仍在变化/) }
      finally { await js('window.move = false') }
    })

    await t.test('渲染等待覆盖 loading 和后续 DOM 更新，超时包含诊断', async () => {
      await reset('<div class="el-loading-mask">加载中</div>')
      await assert.rejects(call('wait', { settled: true, timeoutMs: 250 }), /超时.*可见 loading 元素=1/)
      await js('setTimeout(() => { document.body.innerHTML = "<p>第一阶段</p>"; }, 200); setTimeout(() => { document.body.innerHTML = "<p>完成</p>"; }, 400)')
      const start = Date.now()
      await call('wait', { settled: true, text: '完成', timeoutMs: 3000 })
      assert.ok(Date.now() - start >= 850)
      await assert.rejects(call('wait', { settled: true, text: '永不出现', timeoutMs: 250 }), /超时.*目标条件/)
      assert.match(String(await call('wait', { selector: '#missing', timeoutMs: 200 })), /等待超时/)
    })

    await t.test('网络等待捕捉等待前请求、重定向、失败及长连接', async () => {
      for (const path of ['/slow', '/redirect']) {
        await js(`void fetch(${JSON.stringify(origin + path)})`)
        const start = Date.now()
        await call('wait', { networkIdle: true, timeoutMs: 3000 })
        assert.ok(Date.now() - start >= 850)
      }
      await js(`window.abort = new AbortController(); void fetch(${JSON.stringify(origin + '/hold')}, {signal: window.abort.signal}).catch(() => {});`)
      await assert.rejects(call('wait', { networkIdle: true, timeoutMs: 250 }), /超时.*未完成请求=1/)
      await js('window.abort.abort()')
      await call('wait', { networkIdle: true, settled: true, timeoutMs: 3000 })
      const page = (await listPages(port))[0]
      const client = await CdpClient.connect(port, page)
      client.close()
      assert.equal(client.networkState.pending, 0)
      assert.equal(client.isClosed, true)
    })
  } catch (error) {
    t.diagnostic(browserLog)
    throw error
  } finally {
    clearBrowserSession(ctx.sessionId)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    child.kill()
    if (child.exitCode === null) await new Promise<void>(resolve => child.once('exit', () => resolve()))
    // 浏览器子进程释放文件锁可能略晚于父进程退出。
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
