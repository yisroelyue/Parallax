/**
 * 测试模式检测与隔离目录解析（仅测试模式激活，业务代码只读 isTestMode）。
 *
 * 激活方式（满足其一）：
 * - 启动参数 `--parallax-test-mode`（主方式，harness spawn 时传入）；
 * - 环境变量 `PARALLAX_TEST_MODE=1`（备选，供无法传参的启动器）。
 *
 * 隔离约定（目录均由 harness 创建后经环境变量注入）：
 * - `PARALLAX_TEST_HOME`：数据根，覆盖 ~/.parallax（storage/paths.ts 消费）；
 * - `PARALLAX_TEST_USER_DATA`：Electron userData，隔离单实例锁与缓存。
 */

import { join } from 'node:path'

/** 模块级求值一次：启动调度只分支一次，之后零开销。 */
const TEST_MODE =
  process.argv.includes('--parallax-test-mode') || process.env.PARALLAX_TEST_MODE === '1'

export function isTestMode(): boolean {
  return TEST_MODE
}

/** 测试模式下的 Electron userData 目录；未注入则回退到数据根下的 userData 子目录。 */
export function testingUserDataDir(home: string): string {
  return process.env.PARALLAX_TEST_USER_DATA || join(home, 'userData')
}
