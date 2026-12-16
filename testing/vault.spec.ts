/** 密码库确定性检查：使用隔离目录，覆盖加密落盘、锁定、旧格式和写盘失败。 */
import assert from 'node:assert/strict'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

let home: string
let file: string
let vault: typeof import('../src/main/services/vault')

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'parallax-vault-'))
  process.env.PARALLAX_TEST_HOME = home
  vault = await import('../src/main/services/vault')
  file = (await import('../src/main/storage/paths')).PARALLAX_PATHS.vaultFile
})
beforeEach(async () => {
  vault.lockVault()
  await rm(file, { force: true })
  await rm(`${file}.tmp`, { recursive: true, force: true })
})
after(async () => {
  vault.lockVault()
  await rm(home, { recursive: true, force: true })
})

test('主密码校验与防止重复初始化覆盖密码库', async () => {
  await assert.rejects(vault.setupVault('abc'), /4–6/)
  await vault.setupVault('1234')
  const previous = await readFile(file, 'utf8')
  await assert.rejects(vault.setupVault('5678'), /已设置/)
  assert.equal(await readFile(file, 'utf8'), previous)
})

test('离开密码本五分钟锁定，返回取消计时，再次离开重新计时', async (context) => {
  await vault.setupVault('1234')
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let lockedCount = 0
  const stopLocked = vault.onVaultLocked(() => { lockedCount += 1 })
  context.after(stopLocked)
  vault.scheduleVaultAutoLock()
  context.mock.timers.tick(5 * 60 * 1000 - 1)
  assert.equal(vault.isVaultUnlocked(), true)
  assert.equal(lockedCount, 0)
  vault.cancelVaultAutoLock()
  context.mock.timers.tick(5 * 60 * 1000)
  assert.equal(vault.isVaultUnlocked(), true)
  vault.scheduleVaultAutoLock()
  context.mock.timers.tick(5 * 60 * 1000 - 1)
  assert.equal(vault.isVaultUnlocked(), true)
  assert.equal(lockedCount, 0)
  context.mock.timers.tick(1)
  assert.equal(vault.isVaultUnlocked(), false)
  assert.equal(lockedCount, 1)
  assert.throws(() => vault.listEntries(), /已锁定/)
})

test('离开后连续切页和隐藏不立即锁定，也不延长五分钟倒计时', async (context) => {
  await vault.setupVault('1234')
  context.mock.timers.enable({ apis: ['setTimeout'] })
  vault.scheduleVaultAutoLock()
  context.mock.timers.tick(2 * 60 * 1000)
  vault.scheduleVaultAutoLock()
  assert.equal(vault.isVaultUnlocked(), true)
  context.mock.timers.tick(3 * 60 * 1000 - 1)
  assert.equal(vault.isVaultUnlocked(), true)
  context.mock.timers.tick(1)
  assert.equal(vault.isVaultUnlocked(), false)
})

test('手动锁定立即生效，旧倒计时不会锁定之后的新解锁', async (context) => {
  await vault.setupVault('1234')
  context.mock.timers.enable({ apis: ['setTimeout'] })
  vault.scheduleVaultAutoLock()
  vault.lockVault()
  assert.equal(vault.isVaultUnlocked(), false)
  assert.equal(await vault.unlockVault('1234'), true)
  context.mock.timers.tick(5 * 60 * 1000)
  assert.equal(vault.isVaultUnlocked(), true)
})

test('自由文本加密落盘，读写与复制保留全文、空格和换行', async () => {
  await vault.setupVault('123456')
  const content = '  私密账号\n秘密口令🔑\r\n私密备注\n  '
  const item = await vault.addEntry({ title: '测试条目', content })
  assert.equal(item.content, content)
  assert.equal(vault.listEntries()[0].content, content)
  assert.equal(vault.entryContent(item.id), content)
  const text = await readFile(file, 'utf8')
  for (const value of ['测试条目', '私密账号', '私密备注', '秘密口令']) assert.ok(!text.includes(value))
  vault.lockVault()
  assert.deepEqual(await vault.vaultStatus(), { hasVault: true, unlocked: false, count: 1 })
  assert.throws(() => vault.listEntries(), /已锁定/)
  assert.throws(() => vault.entryContent(item.id), /已锁定/)
  assert.equal(await vault.unlockVault('0000'), false)
  assert.equal(vault.isVaultUnlocked(), false)
  assert.equal(await vault.unlockVault('123456'), true)
  assert.equal(vault.listEntries()[0].content, content)
  await vault.updateEntry({ ...item, title: '改过标题' })
  assert.equal(vault.entryContent(item.id), content)
  await vault.updateEntry({ ...item, content: '新正文\n第二行' })
  vault.lockVault()
  assert.equal(await vault.unlockVault('123456'), true)
  assert.equal(vault.entryContent(item.id), '新正文\n第二行')
  await vault.removeEntry(item.id)
  assert.deepEqual(vault.listEntries(), [])
  vault.lockVault()
  assert.equal((await vault.vaultStatus()).count, 0)
})

test('旧版 CBC 条目将账号、密码、备注无损合并为正文，编辑后不重复追加', async () => {
  const salt = randomBytes(16)
  const iv = randomBytes(16)
  const key = pbkdf2Sync('1234', salt, 120000, 32, 'sha256')
  const entry = { id: 'legacy', title: '旧条目', username: '旧账号', password: '旧密码\n含换行', notes: '旧备注', kind: 'server', createdAt: '2025-01-01T00:00:00Z' }
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  const data = Buffer.concat([iv, cipher.update(`PARALLAXPW1${JSON.stringify({ entries: [entry] })}`), cipher.final()])
  await writeFile(file, JSON.stringify({ version: 1, count: 1, kdf: { salt: salt.toString('hex'), iterations: 120000 }, data: data.toString('base64') }))
  assert.equal(await vault.unlockVault('1234'), true)
  const item = vault.listEntries()[0]
  assert.equal(item.content, '账号：旧账号\n密码：旧密码\n含换行\n备注：旧备注')
  assert.ok(!('username' in item))
  assert.ok(!('password' in item))
  await vault.updateEntry({ ...item, content: '修改后的自由文本' })
  vault.lockVault()
  assert.equal(await vault.unlockVault('1234'), true)
  assert.equal(vault.entryContent('legacy'), '修改后的自由文本')
  assert.equal(vault.listEntries()[0].createdAt, entry.createdAt)
})

test('写盘失败不修改已提交的内存状态或原文件', async () => {
  await vault.setupVault('1234')
  const item = await vault.addEntry({ title: '原条目', content: '原正文' })
  const previous = await readFile(file, 'utf8')
  await mkdir(`${file}.tmp`)
  await assert.rejects(vault.addEntry({ title: '失败新增', content: '失败正文' }))
  await assert.rejects(vault.updateEntry({ ...item, content: '失败正文' }))
  await assert.rejects(vault.removeEntry(item.id))
  assert.equal(vault.listEntries().length, 1)
  assert.equal(vault.entryContent(item.id), '原正文')
  assert.equal(await readFile(file, 'utf8'), previous)
})

test('损坏文件报错并保留，不能误当作首次设置覆盖', async () => {
  await writeFile(file, '{损坏')
  await assert.rejects(vault.vaultStatus(), /读取失败/)
  await assert.rejects(vault.setupVault('1234'), /读取失败/)
  assert.equal(await readFile(file, 'utf8'), '{损坏')
})

test('新建与编辑拒绝空白正文，不能误覆盖已有内容', async () => {
  await vault.setupVault('1234')
  await assert.rejects(vault.addEntry({ title: '空正文', content: ' \n ' }), /内容/)
  const item = await vault.addEntry({ title: '有效条目', content: '原始正文' })
  await assert.rejects(vault.updateEntry({ ...item, content: '\n\t' }), /内容/)
  assert.equal(vault.entryContent(item.id), '原始正文')
})
