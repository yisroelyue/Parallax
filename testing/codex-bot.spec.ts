/** 常驻 CLI 协议检查：通过真实本地子进程验证复用、流式与生命周期，不调用模型。 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCodexClient } from '../src/main/agent-runtime/bots/codex/cli'
import { createClaudeClient } from '../src/main/agent-runtime/bots/claude/cli'
import { createCliFixture } from './cli-fixture'

for (const [botId, createClient] of [['codex', createCodexClient], ['claude', createClaudeClient]] as const) {
  test(`${botId} 常驻：同进程多轮、目录隔离、中文流式、取消、恢复、配置变化与退出`, { timeout: 20000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), `parallax-${botId}-中文 空格-`))
    const { capture, journal, launcher } = await createCliFixture(dir, botId)
    const cwd = join(dir, '项目一')
    const otherCwd = join(dir, '项目二')
    await mkdir(cwd)
    await mkdir(otherCwd)
    let client = createClient()
    const run = (prompt: string, options: Record<string, unknown> = {}) => client.run({ prompt, cwd, dataDir: dir, ...options })
    const expected = '完整答复\n\n**中文结果**'
    try {
      const prompt = '  老大："修复" & echo %PATH%\n第二行🙂  '
      assert.equal(await run(prompt), expected)
      assert.equal((await capture()).prompt, prompt)
      const pid = (await capture()).pid
      await run('继续')
      assert.equal((await capture()).pid, pid, '同目录第二轮必须使用原进程')
      let frames = await journal()
      assert.equal(frames.filter(frame => frame.type === 'spawn').length, 1)
      if (botId === 'codex') {
        assert.equal(frames.filter(frame => frame.method === 'initialize').length, 1)
        assert.equal(frames.filter(frame => frame.method === 'thread/start').length, 1)
        assert.equal(frames.filter(frame => frame.method === 'turn/start').length, 2)
      }
      let streamed = ''
      assert.equal(await run('流式过程', {
        onText: (text: string) => { streamed += text; if (streamed === '完整答复') void writeFile(join(dir, 'stream-received'), 'ok') },
      }), expected)
      assert.equal(streamed, expected, '正文须在完成之前传出，且不能丢中文或重复正文')
      await run('另一个目录', { cwd: otherCwd })
      assert.notEqual((await capture()).pid, pid)
      await run('切回原目录')
      assert.notEqual((await capture()).pid, pid)
      const currentPid = (await capture()).pid
      await assert.rejects(run('失败'), /测试失败/)
      await run('失败后继续')
      assert.equal((await capture()).pid, currentPid, '普通任务失败不应重启进程')
      const controller = new AbortController()
      const pending = run('等待取消', { signal: controller.signal, onText: () => controller.abort(new Error('用户取消')) })
      await assert.rejects(pending, /取消/)
      await run('中断后继续')
      assert.equal((await capture()).pid, currentPid, '已确认中断后继续复用原进程')
      await assert.rejects(run('已取消不能启动', { signal: controller.signal }), /取消/)
      await assert.rejects(run('等待取消', { timeoutMs: 150 }), /超时/)
      await run('超时中断后继续')
      assert.equal((await capture()).pid, currentPid)
      await client.dispose()
      client = createClient()
      await run('宿主重启后续接')
      const newPid = (await capture()).pid
      assert.notEqual(newPid, pid)
      frames = await journal()
      assert.ok(frames.every(frame => frame.method !== 'thread/resume'))
      assert.ok(!(await capture()).args.includes('--resume'))
      await writeFile(join(dir, 'config.json'), JSON.stringify({ [`${botId}Path`]: launcher, model: 'test-model' }), 'utf8')
      await run('模型配置变化')
      assert.notEqual((await capture()).pid, newPid, '连接配置变化后重建进程')
      await assert.rejects(run('崩溃'), /退出/)
      await run('崩溃后下次恢复')
      assert.equal(await run('正常继续'), expected)
      await assert.rejects(run('不响应中断', { timeoutMs: 150 }), /超时/)
      await run('强制回收后恢复')
      await client.dispose()
      await assert.rejects(run('关闭后不能启动'), /关闭/)
    } finally {
      await client.dispose()
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
}
