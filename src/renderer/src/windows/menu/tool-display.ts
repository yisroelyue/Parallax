/**
 * 工具行格式化：Flutter helpers.dart 的移植。
 * 中文名映射 / 前置图标 / 行标题（编辑器类带子命令）/ 参数摘要（保留完整原文，展示层控制省略）。
 */

import type { ToolEvent } from '@shared/chat'
import type { Component } from 'vue'
import {
  IconBrain, IconBrowser, IconClock, IconEdit, IconFileSearch, IconListCheck,
  IconMessageCircle, IconMouse, IconPuzzle, IconRobot, IconTerminal, IconTrash,
} from '@tabler/icons-vue'

/** 工具名 → 中文显示名（状态行与折叠组共用）。 */
const TOOL_DISPLAY_NAMES: Record<string, string> = {
  ask_user_question: '提问用户',
  execute_command: '执行命令',
  read: '读取文件',
  write: '写入文件',
  edit: '编辑文件',
  delete: '删除文件',
  grep: '搜索内容',
  glob: '查找文件',
  remember: '保存记忆',
  forget: '删除记忆',
  list_memories: '查看记忆',
  list_todos: '查看待办',
  edit_todo: '编辑待办',
  schedule_wake: '设置定时任务',
  list_scheduled: '查看定时任务',
  cancel_scheduled: '取消定时任务',
  delegate_to_bot: '委托 Bot',
  notify_agent: '通知主 Agent',
  read_bot_session: '查看 Bot 会话',
  read_bot_rules: '读取 Bot 规范',
  update_bot_rules: '更新 Bot 规范',
  read_project_context: '读取项目规范',
  update_project_context: '更新项目规范',
  load_tools: '加载工具',
  codex_ask: 'Codex 问答',
  codex_task: 'Codex 执行任务',
  codex_sessions: 'Codex 会话',
  list_windows: '查看窗口',
  focus_window: '聚焦窗口',
  screenshot: '截取屏幕',
  keyboard_type: '输入文本',
  key_press: '按下按键',
  mouse_click: '点击鼠标',
  mouse_move: '移动鼠标',
  mouse_drag: '拖动鼠标',
  mouse_scroll: '滚动鼠标',
  wait: '等待',
  browser_connect: '连接浏览器',
  browser_pages: '管理浏览器标签页',
  browser_navigate: '打开网页',
  browser_snapshot: '查看网页结构',
  browser_click: '点击网页元素',
  browser_type: '输入网页文本',
  browser_read: '读取网页',
  browser_wait: '等待网页元素',
  browser_screenshot: '截取网页',
  browser_eval: '执行网页脚本',
}

export function toolDisplayName(name: string): string {
  return TOOL_DISPLAY_NAMES[name] ?? name
}

/** 时间线节点按工具名稳定配色，统一引用主题变量。 */
export function toolNodeColor(name: string): string {
  const colors: Record<string, string> = {
    execute_command: 'var(--accent)',
    read: 'var(--info)',
    write: 'var(--ok)',
    edit: 'var(--run)',
    delete: 'var(--danger)',
    grep: 'var(--agent-avatar-atlas)',
    glob: 'var(--agent-avatar-lens)',
  }
  if (colors[name]) return colors[name]
  const palette = ['var(--info)', 'var(--ok)', 'var(--run)', 'var(--accent)', 'var(--agent-avatar-atlas)', 'var(--agent-avatar-lens)']
  let hash = 0
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]
}

/** 工具名 → 前置图标；自定义工具沿用默认工具图标。 */
export function toolIconSrc(name: string): Component {
  if (name.startsWith('codex_')) return IconTerminal
  if (name === 'ask_user_question' || name === 'notify_agent') return IconMessageCircle
  if (name === 'delegate_to_bot') return IconRobot
  if (name === 'remember' || name === 'forget' || name === 'list_memories') return IconBrain
  if (name === 'list_todos' || name === 'edit_todo') return IconListCheck
  if (name === 'schedule_wake' || name === 'list_scheduled' || name === 'cancel_scheduled' || name === 'wait') return IconClock
  if (name.startsWith('browser_')) return IconBrowser
  if (['list_windows', 'focus_window', 'screenshot', 'keyboard_type', 'key_press', 'mouse_click', 'mouse_move', 'mouse_drag', 'mouse_scroll'].includes(name)) return IconMouse
  if (name === 'edit' || name === 'write') return IconEdit
  if (name === 'read' || name === 'grep' || name === 'glob') return IconFileSearch
  if (name === 'delete') return IconTrash
  if (name === 'read_bot_rules' || name === 'read_bot_session' || name === 'read_project_context') return IconFileSearch
  if (name === 'update_bot_rules' || name === 'update_project_context') return IconEdit
  if (name === 'load_tools') return IconPuzzle
  if (name === 'execute_command' || name.startsWith('terminal_')) {
    return IconTerminal
  }
  return IconPuzzle
}

function humanValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(humanValue).join(', ')
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}: ${humanValue(item)}`)
      .join(', ')
  }
  return String(value)
}

/** 行标题：工具中文名。 */
export function toolRowTitle(event: ToolEvent): string {
  return toolDisplayName(event.name)
}

/** 写入正文不在工具详情中展示，过滤时不修改原始调用参数。 */
export function toolDisplayParameters(event: ToolEvent): unknown {
  if (event.name !== 'write' || !event.parameters || typeof event.parameters !== 'object' || Array.isArray(event.parameters)) return event.parameters
  const parameters = Object.fromEntries(Object.entries(event.parameters).filter(([key]) => key !== 'content'))
  return Object.keys(parameters).length ? parameters : undefined
}

/** 参数摘要保留可展示参数的原文，由界面决定省略。 */
export function toolSummary(event: ToolEvent): string {
  const parameters = toolDisplayParameters(event)
  if (parameters == null) return ''
  if (typeof parameters === 'object' && !Array.isArray(parameters)) {
    const command = (parameters as Record<string, unknown>).command
    if (typeof command === 'string' && command.trim()) return command
  }
  return humanValue(parameters)
}
/** 单行摘要：换行压平为空格（工具行整体 ellipsis）。 */
export function toolSummarySingleLine(event: ToolEvent): string {
  return toolSummary(event)
    .replaceAll('\r', '')
    .replaceAll('\n', ' ')
}
