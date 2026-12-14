/**
 * / 命令注册表：聊天命令注册表。
 * 只放元数据与纯查找逻辑；执行动作在 MenuApp 的 executeCommand 分派，
 * 避免注册表反向依赖会话 store / Agent 客户端。
 *
 * behavior 语义：
 * - immediate：确认后清空输入框并立即执行；
 * - prepareInput：确认后把输入框写为 `/名 `（尾随空格）等补参，
 *   发送时剥掉前缀、以参数调用 executeWithArgument。
 */

import type { PaletteItem } from '../../services/palette-filter'
import {
  IconArrowUp as sendUp,
  IconChartBar as analyze,
  IconCopy as copy,
  IconEdit as edit,
  IconFileText as read,
  IconFlask as test,
  IconFolderPlus as project,
  IconHelpCircle as workbenchHelp,
  IconRefresh as redo,
  IconPalette as palette,
  IconTrash as deleted,
  IconListDetails as todo,
} from '@tabler/icons-vue'

export type CommandBehavior = 'immediate' | 'prepareInput'

export interface CommandEntry extends PaletteItem {
  behavior: CommandBehavior
}

export const COMMANDS: CommandEntry[] = [
  { name: 'help', description: '查看所有命令', behavior: 'immediate', icon: workbenchHelp },
  { name: 'project', description: '创建并选中项目：/project 项目名（用户目录/ParallaxProjects）', behavior: 'prepareInput', icon: project },
  { name: 'todo', description: '添加待办事项，在输入框填写内容（!内容标记重要）', behavior: 'prepareInput', icon: todo },
  {
    name: 'palette',
    description: '打开调色板，点击复制十六进制颜色编码',
    behavior: 'immediate',
    icon: palette,
  },
  {
    name: 'test',
    description: '发送一条测试消息，验证对话链路是否正常',
    behavior: 'immediate',
    icon: test,
  },
  {
    name: 'test-ui',
    description: '显示包含表格、代码、公式等组件的本地模拟消息',
    behavior: 'immediate',
    icon: test,
  },
  {
    name: 'clear',
    description: '清空当前会话并新开会话',
    behavior: 'immediate',
    icon: deleted,
  },
  {
    name: 'compact',
    description: '压缩对话上下文（仅 Agent）',
    behavior: 'immediate',
    icon: analyze,
  },
  {
    name: 'status',
    description: '查看当前上下文长度和对话状态（仅 Agent）',
    behavior: 'immediate',
    icon: read,
  },
  {
    name: 'file',
    description: '选择文件并插入绝对路径',
    behavior: 'immediate',
    icon: edit,
  },
  { name: 'rollback', description: '回滚上一次文件改动', behavior: 'immediate', icon: redo },
  { name: 'retry', description: '重新生成最后一条回复（仅 Agent）', behavior: 'immediate', icon: sendUp },
  { name: 'copy', description: '复制当前会话的消息 JSON', behavior: 'immediate', icon: copy },
  {
    name: 'copy-txt',
    description: '复制当前对话的文本内容',
    behavior: 'immediate',
    icon: copy,
  },
]

/** 固定置顶优先表（恒排最前，表序即展示序）。 */
export const COMMAND_PRIORITY: string[] = []

/** 发送时精确匹配（忽略大小写，不含 / 前缀）。 */
export function findExactCommand(text: string): CommandEntry | null {
  const lower = text.trim().toLowerCase()
  if (!lower.startsWith('/')) return null
  return COMMANDS.find((command) => command.name === lower.slice(1)) ?? null
}

/** 发送时 prepareInput 前缀匹配：`/名 参数` → 命令 + 参数；不匹配返回 null。 */
export function matchPrepareCommand(
  text: string,
): { command: CommandEntry; argument: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const command = COMMANDS.find(
    (item) =>
      item.behavior === 'prepareInput' &&
      trimmed.toLowerCase().startsWith(`/${item.name.toLowerCase()} `),
  )
  if (!command) return null
  return { command, argument: trimmed.slice(command.name.length + 2).trim() }
}
