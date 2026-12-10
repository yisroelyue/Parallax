import { statSync, watch, type FSWatcher } from 'node:fs'
import { isAbsolute, posix, resolve } from 'node:path'
import type { ProjectDirChange } from '../../shared/project-protocol'

/** 只过滤事件，不扫描或加载这些目录的正文。系统仍可能产生底层通知。 */
const IGNORED = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'coverage', '.next', '.nuxt', '.cache'])
const MAX_BATCH_PATHS = 1000

/** 一个项目面板对应一个递归监听器；调用方负责在切换和销毁时释放。 */
export function watchProjectDirectory(address: string, listener: (change: ProjectDirChange) => void): () => void {
  if (!isAbsolute(address.trim())) throw new Error('项目监听地址必须是绝对路径')
  const root = resolve(address.trim())
  let watcher: FSWatcher | undefined
  let batchTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let failed = false
  let identity = ''
  let fullRefresh = false
  const paths = new Set<string>()
  const directories = new Set<string>()

  function flush(): void {
    batchTimer = undefined
    if (stopped) return
    listener({ address, paths: [...paths], directories: fullRefresh ? null : [...directories] })
    paths.clear()
    directories.clear()
    fullRefresh = false
  }

  function enqueue(event: 'rename' | 'change', filename: string | null): void {
    if (stopped) return
    const path = filename?.replace(/\\/gu, '/')
    if (path && path.split('/').some((part) => IGNORED.has(part))) return
    if (!path || paths.size >= MAX_BATCH_PATHS) {
      fullRefresh = true
      paths.clear()
      directories.clear()
    } else if (!fullRefresh) {
      paths.add(path)
      // 正文变化不重读目录；新建、删除和改名由 rename 事件使父层失效。
      if (event === 'rename') {
        const parent = posix.dirname(path)
        directories.add(parent === '.' ? '' : parent)
      }
    }
    // 固定窗口合并，持续写入也不会一直推迟通知。
    batchTimer ??= setTimeout(flush, 300)
  }

  function reconnect(error: unknown): void {
    watcher?.close()
    watcher = undefined
    if (stopped) return
    if (!failed) {
      failed = true
      listener({ address, paths: [], directories: null, error: `项目目录监听暂时中断：${error instanceof Error ? error.message : String(error)}` })
    }
    retryTimer ??= setTimeout(() => {
      retryTimer = undefined
      connect()
    }, 2000)
    retryTimer.unref()
  }

  function connect(): void {
    if (stopped) return
    try {
      const info = statSync(root)
      if (!info.isDirectory()) throw new Error('地址不是目录')
      identity = `${info.dev}:${info.ino}`
      watcher = watch(root, { recursive: true, persistent: false }, enqueue)
      watcher.on('error', reconnect)
      if (failed) {
        failed = false
        fullRefresh = true
        batchTimer ??= setTimeout(flush, 300)
      }
    } catch (error) {
      reconnect(error)
    }
  }

  connect()
  // 根目录被整体移动或替换时，系统可能不报错；低频检查根节点身份即可恢复，无需扫描文件。
  const healthTimer = setInterval(() => {
    if (!watcher || stopped) return
    try {
      const info = statSync(root)
      if (!info.isDirectory() || `${info.dev}:${info.ino}` !== identity) throw new Error('项目根目录已变化')
    } catch (error) {
      reconnect(error)
    }
  }, 5000)
  healthTimer.unref()
  return () => {
    stopped = true
    watcher?.close()
    if (batchTimer) clearTimeout(batchTimer)
    if (retryTimer) clearTimeout(retryTimer)
    clearInterval(healthTimer)
    paths.clear()
    directories.clear()
  }
}
