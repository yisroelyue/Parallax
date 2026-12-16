import { ToolRegistry } from './types.js'

export function registerArtifactTools(registry: ToolRegistry): void {
  registry.register({
    name: 'deliver_artifact',
    lazy: true,
    summary: '将已完成的文件交付到成品库并通知用户',
    description: '将已完成的文件复制交付到成品库并通知用户。同名覆盖更新，保留源文件。制作与修改全部完成后调用一次。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '已完成的源文件绝对路径' },
        name: { type: 'string', description: '成品中文文件名，含扩展名，不含目录。省略时沿用源文件名' },
      },
      required: ['path'],
    },
    async execute(args, ctx) {
      if (typeof args.path !== 'string' || (args.name !== undefined && typeof args.name !== 'string')) {
        throw new Error('成品路径和名称必须是字符串')
      }
      const { basename } = await import('node:path')
      const { deliverArtifact } = await import('../../services/artifacts.js')
      return deliverArtifact(args.path, (args.name as string | undefined) ?? basename(args.path), ctx)
    },
  })
}
