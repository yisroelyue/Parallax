import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** 同一文件的写操作串行化，避免多窗口并发保存互相覆盖。 */
const writeQueues = new Map<string, Promise<unknown>>()

function enqueue<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(file) ?? Promise.resolve()
  const next = previous.then(operation, operation)
  writeQueues.set(
    file,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** 先写临时文件再 rename，避免中途崩溃留下半截 JSON。 */
export function writeJson(file: string, value: unknown): Promise<void> {
  return enqueue(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    const temp = `${file}.tmp`
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    // Windows 上读取方短暂持有目标文件时 rename 会返回 EPERM/EBUSY；重试仍保持原子替换。
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt >= 5) throw error
        await delay(10 * 2 ** attempt)
      }
    }
  })
}

/**
 * 严格读文本：文件不存在返回 null，其余错误（权限、编码等）照实抛。
 * 读用户可编辑的文件时不要吞掉所有异常，否则故障会被伪装成「没有文件」。
 */
export async function readTextStrict(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** 文本原子覆盖写：与 writeJson 共用串行队列，先写临时文件再 rename。 */
export function writeText(file: string, content: string): Promise<void> {
  return enqueue(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    const temp = `${file}.tmp`
    await writeFile(temp, content, 'utf8')
    try {
      await rename(temp, file)
    } catch {
      // Windows 上目标被短暂占用时 rename 会失败：退化为直接覆写，避免保存丢失
      await writeFile(file, content, 'utf8')
      await rm(temp, { force: true })
    }
  })
}
