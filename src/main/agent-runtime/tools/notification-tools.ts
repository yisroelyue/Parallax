import { ToolRegistry } from './types.js'

/** 主动通知入口；Bot 通过工具白名单声明使用。 */
export function registerNotificationTools(registry: ToolRegistry): void {
  registry.register({
    name: 'send_notification',
    lazy: true,
    summary: '向用户发送桌面通知，可查看正文或进入对话',
    description: '向用户发送一条桌面通知。资讯、公告等阅读类内容使用 openMode: content 弹窗查看完整正文；需要继续处理时使用 conversation 打开当前对话（默认）。仅在需要主动提醒用户时调用。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 100, description: '简短通知标题' },
        body: { type: 'string', minLength: 1, maxLength: 2000, description: '通知正文' },
        openMode: { type: 'string', enum: ['content', 'conversation'], description: '点击行为：content 查看正文（支持 Markdown 和来源链接）；conversation 打开当前对话，默认 conversation' },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (typeof args.title !== 'string' || typeof args.body !== 'string') {
        throw new Error('通知标题和正文必须是字符串')
      }
      if (args.openMode !== undefined && args.openMode !== 'content' && args.openMode !== 'conversation') {
        throw new Error('通知打开方式无效')
      }
      ctx.signal?.throwIfAborted()
      const { sendNotification } = await import('../../services/notifications.js')
      ctx.signal?.throwIfAborted()
      const id = sendNotification(args.title, args.body, ctx.sessionId, args.openMode)
      return { id, status: 'sent' }
    },
  })
}
