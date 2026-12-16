// 隔离窗口，验证主动通知与成品通知共用队列且互不影响。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

test('主动通知校验、排队、打开对话与成品自动通知', async () => {
  const api = {}
  let delivered
  let opened = 0
  const contents = []
  let failContent = false
  const events = []
  const js = ts.transpileModule(fs.readFileSync('src/main/services/notifications.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports', 'require', js)(api, id => {
    if (id.startsWith('node:')) return require(id)
    if (id.includes('shared/session')) return { parseEntityKey: key => key === 'agent' ? { kind: 'agent' } : null }
    if (id.includes('shared/channels')) return { IPC: { agentEvent: 'agent-event' } }
    if (id === './agent-host') return { onAgentEvent() {} }
    if (id === './artifacts') return {
      onArtifactDelivered: cb => { delivered = cb },
      listArtifacts: async () => [],
      openArtifact: async () => true,
    }
    return {
      setNotificationCount() {},
      showSummon: () => opened++,
      openNotificationContent: async item => {
        if (failContent) throw new Error('窗口加载失败')
        contents.push({ ...item })
      },
      getWindow: () => ({ isDestroyed: () => false, webContents: {
        send: (...args) => events.push(args), isLoading: () => false,
      } }),
    }
  })
  await api.initializeNotifications()
  assert.throws(() => api.sendNotification(' ', '正文'))
  assert.throws(() => api.sendNotification('标题', 'x'.repeat(2001)))
  assert.throws(() => api.sendNotification('标题', '正文', 'invalid'))
  assert.throws(() => api.sendNotification('标题', '正文', 'agent', 'invalid'))
  const id = api.sendNotification(' 标题 ', ' 正文 ')
  assert.equal(api.visibleNotifications()[0].type, 'message')
  assert.equal(api.visibleNotifications()[0].title, '标题')
  delivered({ name: '报告.md' }, 'created')
  delivered({ name: '报告.md' }, 'updated')
  assert.equal(api.visibleNotifications().length, 2)
  assert.equal(api.visibleNotifications()[1].title, '成品已更新')
  api.sendNotification('第二条', '正文')
  api.sendNotification('排队通知', '正文')
  assert.equal(api.visibleNotifications().length, 3)
  await api.openNotification(id)
  assert.equal(opened, 1)
  assert.ok(events.some(([channel, data]) => channel === 'agent-event' && data.type === 'task.open'))
  assert.ok(api.visibleNotifications().some(item => item.title === '排队通知'))

  // 正文模式保留完整内容，移除卡片后补队列，不打开原对话。
  for (const item of api.visibleNotifications()) api.dismissNotification(item.id)
  const body = '## 今日资讯\n\n完整摘要\n\n[来源](https://example.com/news)'
  const contentId = api.sendNotification('今日资讯', body, 'agent', 'content')
  api.sendNotification('通知二', '正文')
  api.sendNotification('通知三', '正文')
  const queuedId = api.sendNotification('待补入', '正文')
  failContent = true
  await assert.rejects(api.openNotification(contentId), /窗口加载失败/)
  assert.ok(api.visibleNotifications().some(item => item.id === contentId))
  failContent = false
  await api.openNotification(contentId)
  assert.equal(opened, 1)
  assert.equal(contents.length, 1)
  assert.equal(contents[0].body, body)
  assert.equal(contents[0].openMode, 'content')
  assert.ok(!api.visibleNotifications().some(item => item.id === contentId))
  assert.ok(api.visibleNotifications().some(item => item.id === queuedId))
  await api.openNotification(contentId)
  assert.equal(contents.length, 1)
})
