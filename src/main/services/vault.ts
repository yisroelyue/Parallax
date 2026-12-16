import {
  createCipheriv,
  createDecipheriv,
  pbkdf2,
  randomBytes,
  randomInt,
} from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { EventEmitter } from 'node:events'
import type { VaultEntry } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'

/**
 * 密码本：沿用旧版加密封装，条目统一为自由文本，读取时兼容旧字段。
 *
 * - PBKDF2-SHA256，120000 轮，盐 16 字节（hex 存储），派生 32 字节密钥；
 * - AES-256-CBC + PKCS7，IV 16 字节，`data = base64(iv + ciphertext)`；
 * - 明文为 `PARALLAXPW1` 前缀 + JSON `{entries:[...]}`，前缀用于校验 PIN；
 * - 文件头明文保存 version/count/kdf，锁定态也能显示条目数。
 *
 * 解锁后条目与密钥只驻留主进程内存，lock() 即清除。
 */

const MAGIC = 'PARALLAXPW1'
const ITERATIONS = 120000
const KEY_LENGTH = 32
const IV_LENGTH = 16

const maybeDerive = (
  pin: string,
  salt: Buffer,
  iterations: number,
  callback: (error: Error | null, key: Buffer) => void,
): void => {
  pbkdf2(pin, salt, iterations, KEY_LENGTH, 'sha256', callback)
}

function deriveKey(pin: string, salt: string, iterations: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    maybeDerive(pin, Buffer.from(salt, 'hex'), iterations, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

interface VaultFile {
  version?: unknown
  count?: unknown
  kdf?: { salt?: unknown; iterations?: unknown }
  data?: unknown
}

interface VaultPayload {
  entries: VaultEntry[]
}

let entries: VaultEntry[] | null = null
let derivedKey: Buffer | null = null
let saltHex: string | null = null
let lockTimer: ReturnType<typeof setTimeout> | undefined
const vaultEvents = new EventEmitter()

/** 同步通知窗口清除锁定后的明文与未保存草稿。 */
export function onVaultLocked(listener: () => void): () => void {
  vaultEvents.on('locked', listener)
  return () => { vaultEvents.off('locked', listener) }
}

/** 返回密码本页面时取消自动锁定倒计时。 */
export function cancelVaultAutoLock(): void {
  clearTimeout(lockTimer)
  lockTimer = undefined
}

/** 离开密码本后保留五分钟，连续切页或隐藏不会延长已有倒计时。 */
export function scheduleVaultAutoLock(): void {
  if (lockTimer) return
  lockTimer = setTimeout(lockVault, 5 * 60 * 1000)
  lockTimer.unref()
}

export function isVaultUnlocked(): boolean {
  return entries !== null
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex')
}

/** 损坏或无权限时保留原文件并报错，防止首次设置覆盖已有密码库。 */
async function readRaw(): Promise<VaultFile | null> {
  try {
    const raw = await readFile(PARALLAX_PATHS.vaultFile, 'utf8')
    return JSON.parse(raw) as VaultFile
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('密码库读取失败，请检查文件权限或恢复备份')
  }
}

export async function hasVault(): Promise<boolean> {
  return (await readRaw()) !== null
}

export async function vaultEntryCount(): Promise<number> {
  const raw = await readRaw()
  const count = raw?.count
  return typeof count === 'number' && Number.isFinite(count) ? count : 0
}

async function persist(next: VaultEntry[], key = derivedKey, salt = saltHex): Promise<void> {
  if (!key || !salt) throw new Error('密码本已锁定')
  const payload = Buffer.from(
    `${MAGIC}${JSON.stringify({ entries: next } satisfies VaultPayload)}`,
    'utf8',
  )
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()])
  const file = {
    version: 1,
    count: next.length,
    kdf: { salt, iterations: ITERATIONS },
    data: Buffer.concat([iv, encrypted]).toString('base64'),
  }
  await mkdir(dirname(PARALLAX_PATHS.vaultFile), { recursive: true })
  const temporary = `${PARALLAX_PATHS.vaultFile}.tmp`
  await writeFile(temporary, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, PARALLAX_PATHS.vaultFile)
}

/** 首次设置主密码：创建空库并保持解锁状态。 */
export async function setupVault(pin: string): Promise<void> {
  if (!/^\d{4,6}$/.test(pin)) throw new Error('主密码须为 4–6 位数字')
  if (await hasVault()) throw new Error('密码本已设置，请先解锁')
  const salt = randomHex(16)
  const key = await deriveKey(pin, salt, ITERATIONS)
  await persist([], key, salt)
  saltHex = salt
  derivedKey = key
  entries = []
}

/**
 * 用主密码解锁。PIN 错误 / 库损坏返回 false，且不留下任何密钥。
 * 注意：成功时条目明文留在主进程内存，直到 lock()。
 */
export async function unlockVault(pin: string): Promise<boolean> {
  lockVault()
  const raw = await readRaw()
  if (!raw) return false
  try {
    const salt = typeof raw.kdf?.salt === 'string' ? raw.kdf.salt : ''
    const iterations =
      typeof raw.kdf?.iterations === 'number' && raw.kdf.iterations > 0
        ? raw.kdf.iterations
        : ITERATIONS
    if (!salt || typeof raw.data !== 'string') return false

    const data = Buffer.from(raw.data, 'base64')
    const key = await deriveKey(pin, salt, iterations)
    const iv = data.subarray(0, IV_LENGTH)
    const decipher = createDecipheriv('aes-256-cbc', key, iv)
    const plain = Buffer.concat([decipher.update(data.subarray(IV_LENGTH)), decipher.final()])
    const text = plain.toString('utf8')
    if (!text.startsWith(MAGIC)) return false

    const payload = JSON.parse(text.slice(MAGIC.length)) as { entries?: unknown[] }
    const parsed = Array.isArray(payload.entries) ? payload.entries : []
    entries = parsed
      .filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object')
      .map((entry) => ({
        id: String(entry.id ?? ''),
        title: String(entry.title ?? ''),
        // 仅在旧条目没有正文时合并，后续修改不会重复追加旧字段。
        content: typeof entry.content === 'string' ? entry.content : [
          entry.username ? `账号：${String(entry.username)}` : '',
          entry.password ? `密码：${String(entry.password)}` : '',
          entry.notes ? `备注：${String(entry.notes)}` : '',
        ].filter(Boolean).join('\n'),
        createdAt: String(entry.createdAt ?? new Date().toISOString()),
      }))
      .filter((entry) => entry.id !== '')
    derivedKey = key
    saltHex = salt
    return true
  } catch {
    lockVault()
    return false
  }
}

/** 锁定：清除内存中的明文条目与派生密钥。 */
export function lockVault(): void {
  cancelVaultAutoLock()
  entries = null
  derivedKey?.fill(0)
  derivedKey = null
  saltHex = null
  vaultEvents.emit('locked')
}

function requireUnlocked(): VaultEntry[] {
  if (!entries) throw new Error('密码本已锁定')
  return entries
}

export function listEntries(): VaultEntry[] {
  return requireUnlocked().map((entry) => ({ ...entry }))
}

/** 供主进程复制整段正文，保留换行与空格。 */
export function entryContent(id: string): string {
  const entry = requireUnlocked().find((value) => value.id === id)
  if (!entry) throw new Error('条目不存在')
  return entry.content
}

function newEntryId(): string {
  return (BigInt(Date.now()) * 1000n + BigInt(randomInt(0, 1000))).toString()
}

export async function addEntry(input: {
  title: string
  content: string
}): Promise<VaultEntry> {
  const list = requireUnlocked()
  if (!input.title.trim() || !input.content.trim()) throw new Error('请填写标题和内容')
  const entry: VaultEntry = {
    id: newEntryId(),
    title: input.title,
    content: input.content,
    createdAt: new Date().toISOString(),
  }
  const next = [entry, ...list]
  await persist(next)
  entries = next
  return { ...entry }
}

export async function updateEntry(value: VaultEntry): Promise<void> {
  const list = requireUnlocked()
  const index = list.findIndex((entry) => entry.id === value.id)
  if (index === -1) throw new Error('条目不存在')
  if (!value.title.trim() || !value.content.trim()) throw new Error('请填写标题和内容')
  const next = [...list]
  next[index] = {
    id: value.id,
    title: value.title,
    content: value.content,
    createdAt: value.createdAt || list[index].createdAt,
  }
  await persist(next)
  entries = next
}

export async function removeEntry(id: string): Promise<void> {
  const list = requireUnlocked()
  const next = list.filter((entry) => entry.id !== id)
  if (next.length === list.length) return
  await persist(next)
  entries = next
}

/** 供设置页展示：无需解锁即可知道的库状态。 */
export async function vaultStatus(): Promise<{
  hasVault: boolean
  unlocked: boolean
  count: number
}> {
  const raw = await readRaw()
  const count = typeof raw?.count === 'number' ? raw.count : 0
  return {
    hasVault: raw !== null,
    unlocked: entries !== null,
    count: entries !== null ? entries.length : count,
  }
}
