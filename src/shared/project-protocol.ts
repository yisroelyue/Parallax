/** 项目模型的唯一协议来源：项目资料、Agent／Bot 的项目选择、目录浏览投影。 */

/** 项目基础资料。 */
export interface Project {
  /** 系统生成的内部关联标识，修改资料时保持不变。 */
  id: string
  name: string
  description: string
  /** 地址按文本保存，不解析成目录或文件类型。 */
  address: string
}

/** 每个 Bot 的运行时项目选择，空值表示无项目。 */
export interface BotProjectSelection {
  botId: string
  projectId: string | null
}

/** 新建 / 编辑项目提交的字段。 */
export interface ProjectDraft {
  name: string
  description: string
  address: string
}

/** 项目规范／记忆快照：正文来自 `~/.parallax/projects/<id>/context.md`。 */
export interface ProjectContextSnapshot {
  projectId: string
  content: string
  chars: number
  /** 文件最后修改时间（ISO）；文件不存在时没有该值 */
  updatedAt?: string
  /** 规范／记忆文件绝对路径，UI 展示用 */
  path: string
}

/** 项目规范／记忆字符上限，与 Bot 规范同量级（约 4k token）。 */
export const PROJECT_CONTEXT_MAX_CHARS = 16_000

/** 目录树节点：只描述展示所需信息，不含文件内容。 */
export interface ProjectDirNode {
  name: string
  /** 相对项目地址的路径，正斜杠分隔 */
  path: string
  kind: 'file' | 'directory'
}

/** 目录读取状态：区分「地址为空」「不是本地目录」「读取失败」三种提示。 */
export type ProjectDirStatus = 'ok' | 'empty' | 'invalid' | 'error'

export interface ProjectDirSnapshot {
  status: ProjectDirStatus
  /** 实际读取的绝对路径 */
  address: string
  /** 该层的节点（status 为 ok 时有效） */
  nodes: ProjectDirNode[]
  /** invalid / error 时的可读原因 */
  message?: string
}

/** 合并后的磁盘变化：正文只报告路径，不在监听时读取。 */
export interface ProjectDirChange {
  address: string
  /** 相对路径；过多或无法确定路径时由 directories 为 null 表示全量失效。 */
  paths: string[]
  /** 需要重读的目录层级；空字符串表示根层，null 表示所有已缓存层级。 */
  directories: string[] | null
  /** 监听异常时提示用户，恢复连接后自动重读目录。 */
  error?: string
}

/** 当前项目上下文块：Agent／Bot 执行与「查看上下文」共用同一份构造结果。 */
export interface ProjectContextBlock {
  projectId: string
  name: string
  description: string
  address: string
  /** 规范／记忆正文，文件为空时省略 */
  context: string
}

/** 项目面板投影：项目列表 + 当前实体的选择。 */
export interface ProjectPanelSnapshot {
  projects: Project[]
  /** 当前实体的项目 id，未选择时为 null */
  selectedProjectId: string | null
}

/** 未知值是否为合法项目 id（主进程参数消毒用）。 */
export function isProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value)
}
