import type { AppModule } from './types'
import { photoApp } from './photo'
import { viewerApp } from './viewer'

/**
 * 应用注册表：新增应用 = 建目录实现 AppModule + 在这里加一行，
 * 不改 main/index.ts、不改 preload/index.ts。
 */
export const APP_REGISTRY: AppModule[] = [viewerApp, photoApp]
