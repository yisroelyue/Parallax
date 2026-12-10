import type { ChatMessage } from '@shared/chat'

/** 从既有委托终态通知提取展示内容，保留通知的落盘格式与模型语义。 */
export function parseBotResult(message: ChatMessage) {
  if (!message.internalEvent) return null
  const match = /^【Bot (.+?)】委托(完成|失败|取消)（([^\r\n]+)）：\r?\n([\s\S]*)$/.exec(message.text)
  if (!match) return null
  const body = match[4].trim() || '无结果'
  // 摘要只取首段，完整执行结果在 Bot 对话中查看。
  const firstParagraph = body.split(/\r?\n\s*\r?\n/)[0].replace(/\s+/g, ' ')
  return {
    name: match[1],
    status: match[2] === '完成' ? 'completed' : match[2] === '失败' ? 'failed' : 'cancelled',
    body,
    summary: firstParagraph.length > 160 ? `${firstParagraph.slice(0, 160)}…` : firstParagraph,
  }
}
