import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { UiSettings } from '../../shared/types'
import { PARALLAX_PATHS } from '../storage/paths'

/** 仅修改所属模块，保留文件中其他模块与后续新增字段。 */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseOrder(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 10000
    || value.some(key => typeof key !== 'string' || key.length > 256
      || (key !== 'agent' && !/^bot:.+$/u.test(key)))) {
    throw new TypeError('无效的联系人顺序')
  }
  return [...new Set(value as string[])]
}

async function readSettings(): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(PARALLAX_PATHS.uiSettingsFile, 'utf8'))
    if (!isObject(value)) throw new TypeError('无效的界面设置')
    if (value.version !== undefined && value.version !== 1) throw new TypeError('不支持的界面设置版本')
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

function snapshot(value: Record<string, unknown>): UiSettings {
  const contacts = isObject(value.contacts) ? value.contacts : {}
  return { version: 1, contacts: { order: parseOrder(contacts.order ?? []) } }
}

export async function loadUiSettings(): Promise<UiSettings> {
  return snapshot(await readSettings())
}

let writeQueue: Promise<unknown> = Promise.resolve()

/** 串行读改写与同目录原子替换，失败保留原配置并向界面报错。 */
export function saveContactOrder(input: unknown): Promise<UiSettings> {
  const order = parseOrder(input)
  const operation = writeQueue.then(async () => {
    const current = await readSettings()
    const contacts = isObject(current.contacts) ? current.contacts : {}
    const next = { ...current, version: 1, contacts: { ...contacts, order } }
    const path = PARALLAX_PATHS.uiSettingsFile
    const temporary = `${path}.${randomUUID()}.tmp`
    await mkdir(dirname(path), { recursive: true })
    try {
      await writeFile(temporary, JSON.stringify(next, null, 2), 'utf8')
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
    }
    return snapshot(next)
  })
  writeQueue = operation.catch(() => {})
  return operation
}
