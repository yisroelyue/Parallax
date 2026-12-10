import { readProjectContext, saveProjectContext, selectedProjectId } from '../../services/projects.js'
import { PROJECT_CONTEXT_MAX_CHARS } from '../../../shared/project-protocol.js'
import type { ToolContext, ToolRegistry } from './types.js'

/** 按调用实体解析当前项目，不能继承委托方或其他联系人的选择。 */
function currentProjectId(context: ToolContext): string {
  const id = selectedProjectId(context.entity?.kind === 'bot' ? context.entity.id : undefined)
  if (!id) throw new Error('当前会话未选择项目，请先在项目区选择项目')
  return id
}

/** 项目规范工具与项目区共用唯一存储接口，不直接改写项目地址下的文件。 */
export function registerProjectTools(registry: ToolRegistry): void {
  registry.register({
    name: 'read_project_context',
    lazy: true,
    userTurnOnly: true,
    summary: '读取当前项目的规范／记忆',
    description: '读取当前会话选中项目的规范／记忆，返回 projectId、content、chars 和 path。修改前先读取，保留不需要修改的内容；未选择项目时报错。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_args, context) => JSON.stringify(await readProjectContext(currentProjectId(context))),
  })

  registry.register({
    name: 'update_project_context',
    lazy: true,
    userTurnOnly: true,
    exclusiveGroup: 'project-context',
    summary: '整体替换当前项目的规范／记忆',
    description: `整体替换当前项目的规范／记忆。先调用 read_project_context，传回其 projectId 和修改后的完整 Markdown 正文，保留无关内容；不是追加。最多 ${PROJECT_CONTEXT_MAX_CHARS} 字符，空字符串表示清空。项目选择已变化时拒绝写入。共用该项目的会话会在下一次构建项目上下文时读取新内容。`,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'read_project_context 返回的项目 ID，必须仍是当前选中项目。' },
        content: { type: 'string', description: '完整的新规范／记忆正文（Markdown）；空字符串表示清空。' },
      },
      required: ['projectId', 'content'],
      additionalProperties: false,
    },
    execute: async (args, context) => {
      const id = currentProjectId(context)
      if (args.projectId !== id) throw new Error('项目选择已变化或项目 ID 不匹配，请重新读取当前项目规范')
      if (typeof args.content !== 'string') throw new Error('规范／记忆正文必须是字符串；清空请传空字符串')
      const snapshot = await readProjectContext(id)
      await context.undo?.recordEdit(snapshot.path)
      const saved = await saveProjectContext(id, args.content)
      return JSON.stringify({ ok: true, projectId: saved.projectId, chars: saved.chars, path: saved.path })
    },
  })
}
