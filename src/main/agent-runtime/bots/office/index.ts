import type { BotModule } from '../../bot/types.js'
import { officeEnvironmentTool } from './tools.js'
import { wordProcessTool } from './word-tools.js'
import { excelProcessTool } from './excel-tools.js'
import { pptProcessTool } from './ppt-tools.js'

/** Office 文档处理 Bot，脚本与规范随应用一起分发。 */
export const officeBotModule: BotModule = {
  definition: {
    id: 'office', source: 'builtin', interactionType: 'task', agentVisible: true,
    name: 'Office', tag: '文档处理',
    description: '读取、创建和修改 Word（docx）、Excel（xlsx）与 PowerPoint（pptx），支持文档整理、表格公式和演示文稿制作，内置 Python 处理脚本。',
    tools: ['office_environment', 'word_process', 'excel_process', 'ppt_process', 'read', 'write', 'edit', 'execute_command', 'ask_user_question', 'deliver_artifact'],
    maxSteps: 50, timeoutMs: 600_000,
  },
  tools: [officeEnvironmentTool, wordProcessTool, excelProcessTool, pptProcessTool],
}
