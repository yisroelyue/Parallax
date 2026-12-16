// 资讯 Bot 自有后台脚本：每日规则、错过策略和去重均在这里实现，宿主不参与。
const { watch } = require('node:fs')
const { mkdir, readdir, readFile, writeFile, rename } = require('node:fs/promises')
const { join } = require('node:path')

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

async function saveState(file, state) {
  const temp = `${file}.tmp`
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

function occurrence(subscription, now) {
  if (!subscription.enabled || !/^([01]\d|2[0-3]):[0-5]\d$/.test(subscription.time)) return null
  const [hour, minute] = subscription.time.split(':').map(Number)
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute)
  const elapsed = now.getTime() - due.getTime()
  // 首次设定或改时间只影响之后的触发；错过超过一分钟就跳过，避免恢复后补发旧资讯。
  if (elapsed < 0 || elapsed >= 60_000 || Date.parse(subscription.updatedAt) > due.getTime()) return null
  return { due: due.toISOString(), key: `${subscription.revision}:${due.toISOString()}` }
}

exports.setup = async function setup(ctx) {
  const directory = join(ctx.bot.dataDir, 'subscriptions')
  const stateDirectory = join(ctx.bot.dataDir, 'deliveries')
  await mkdir(directory, { recursive: true })
  await mkdir(stateDirectory, { recursive: true })
  const active = new Map()
  let disposed = false
  let stopTimer = () => {}
  let stopDebounce = () => {}
  let checking = null
  let dirty = false

  async function tick() {
    stopTimer()
    // 最长一小时重新对齐电脑时间；无启用订阅时不设定时器。
    let nextDelay = Infinity
    const now = new Date()
    const files = await readdir(directory)
    for (const [id, run] of active) {
      if (!files.includes(id + '.json')) run.controller.abort()
    }
    for (const file of files) {
      if (ctx.signal.aborted) return
      if (!/^[a-zA-Z0-9-]+\.json$/.test(file)) continue
      const subscriptionId = file.slice(0, -5)
      try {
        const subscription = await readJson(join(directory, file))
        if (subscription?.enabled && /^([01]\d|2[0-3]):[0-5]\d$/.test(subscription.time)) {
          const [hour, minute] = subscription.time.split(':').map(Number)
          const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute)
          if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
          nextDelay = Math.min(nextDelay, next.getTime() - now.getTime(), 3_600_000)
        }
        const running = active.get(subscriptionId)
        if (running && (!subscription?.enabled || running.revision !== subscription.revision)) {
          running.controller.abort()
        }
        if (!subscription || (subscription.subscriptionId ?? subscription.taskId) !== subscriptionId || running) continue
        const current = occurrence(subscription, new Date())
        if (!current) continue
        const stateFile = join(stateDirectory, file)
        const previous = await readJson(stateFile)
        if (previous?.key === current.key) continue
        ctx.signal.throwIfAborted()
        // 先记本次触发，再执行；故障不重放，下一天仍可继续。
        await saveState(stateFile, { key: current.key, scheduledFor: current.due, status: 'claimed' })
        ctx.signal.throwIfAborted()
        const latest = await readJson(join(directory, file))
        if (!latest?.enabled || latest.revision !== subscription.revision) continue
        const controller = new AbortController()
        const run = { revision: subscription.revision, controller, promise: null }
        active.set(subscriptionId, run)
        // 不等待模型完成：其他订阅及配置变更仍可独立处理。
        run.promise = ctx.send({
          signal: controller.signal,
          message: `这是订阅 ${subscriptionId}的每日自动推送。请先读取当前订阅配置，若已暂停则结束。检索最新资讯，仅按该编号订阅配置中的主题、条数和发送方式执行；订阅要求为：${subscription.topic}。每条资讯都应有可靠来源，尽量未在本订阅推送过，并给出简短摘要、发布时间和来源链接。默认每条资讯单独调用一次 send_notification，用户要求多条时依次发送多条通知；仅在用户要求汇总时合并。搜索失败就如实结束，不编造；本轮不要修改订阅，也不要向用户提问。`,
        }).then(async result => {
          if (!ctx.signal.aborted && !controller.signal.aborted) await saveState(stateFile, { key: current.key, scheduledFor: current.due, status: result.status })
        }).catch(error => {
          if (!ctx.signal.aborted && !controller.signal.aborted) ctx.log(`订阅 ${subscriptionId} 执行失败：${String(error)}`)
        }).finally(() => { if (active.get(subscriptionId) === run) active.delete(subscriptionId) })
      } catch (error) {
        nextDelay = Math.min(nextDelay, 60_000)
        if (!ctx.signal.aborted) ctx.log(`订阅 ${subscriptionId} 检查失败：${String(error)}`)
      }
    }
    if (!disposed && !ctx.signal.aborted && Number.isFinite(nextDelay)) {
      stopTimer = ctx.setTimeout(requestTick, Math.max(1, nextDelay))
    }
  }

  // 文件变动和定时到点共用串行检查，突发事件只补跑一次。
  function requestTick() {
    if (disposed || ctx.signal.aborted) return Promise.resolve()
    dirty = true
    if (checking) return checking
    checking = (async () => {
      while (dirty && !disposed && !ctx.signal.aborted) {
        dirty = false
        try { await tick() }
        catch (error) {
          if (!disposed && !ctx.signal.aborted) {
            ctx.log(`资讯订阅检查失败：${String(error)}`)
            stopTimer = ctx.setTimeout(requestTick, 60_000)
          }
        }
      }
    })().finally(() => { checking = null })
    return checking
  }

  const watcher = watch(directory, { persistent: false }, (_event, filename) => {
    if (filename && !/^[a-zA-Z0-9-]+\.json$/.test(filename.toString())) return
    if (disposed || ctx.signal.aborted) return
    stopDebounce()
    stopDebounce = ctx.setTimeout(requestTick, 100)
  })
  watcher.on('error', error => {
    if (!disposed && !ctx.signal.aborted) ctx.log(`资讯订阅监听失败：${String(error)}`)
  })
  const stopResume = ctx.onResume(requestTick)
  await requestTick()
  return { async dispose() {
    disposed = true
    watcher.close()
    stopResume()
    stopTimer()
    stopDebounce()
    for (const run of active.values()) run.controller.abort()
    await checking
    await Promise.allSettled([...active.values()].map(run => run.promise))
    active.clear()
  } }
}
