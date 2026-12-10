/**
 * 项目模型确定性检查：项目列表持久化、Bot 运行时选择、规范／记忆文件、目录读取与上下文块。
 *
 * 全部数据写在 PARALLAX_TEST_HOME 隔离目录，不触碰真实用户数据，也不调用模型。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { ProjectDirChange } from '../src/shared/project-protocol'

let home = ''
let projects: typeof import('../src/main/services/projects')
let paths: typeof import('../src/main/storage/paths')

before(async () => {
  // paths 必须在 PARALLAX_TEST_HOME 生效后再加载，否则会指向真实用户目录
  home = await mkdtemp(join(tmpdir(), 'parallax-project-test-'))
  process.env.PARALLAX_TEST_HOME = home
  projects = await import('../src/main/services/projects')
  paths = await import('../src/main/storage/paths')
})

beforeEach(async () => {
  await rm(join(home, 'project'), { recursive: true, force: true })
  await rm(join(home, 'projects'), { recursive: true, force: true })
  await rm(paths.PARALLAX_PATHS.projectWorkspacesDir, { recursive: true, force: true })
  projects.clearAllSelections()
})

after(async () => {
  await rm(home, { recursive: true, force: true })
})

test('命令创建：空目录、项目配置、中文空格名称与当前实体自动选择', async () => {
  const root = paths.PARALLAX_PATHS.projectWorkspacesDir
  assert.equal(root, join(home, 'ParallaxProjects'))
  const created = await projects.createLocalProject('  中文 项目  ')
  assert.equal(created.name, '中文 项目')
  assert.equal(created.address, join(root, '中文 项目'))
  assert.equal(created.description, '')
  assert.deepEqual(await readdir(created.address), [])
  assert.equal(await readFile(paths.projectContextFile(created.id), 'utf8'), '')
  assert.deepEqual(await projects.listProjects(), [created])
  assert.equal(projects.selectedProjectId(), created.id)
  const botProject = await projects.createLocalProject('Bot 项目', 'codex')
  assert.equal(projects.selectedProjectId('codex'), botProject.id)
  assert.equal(projects.selectedProjectId(), created.id)
  await projects.deleteProject(botProject.id)
  assert.deepEqual(await readdir(botProject.address), [])
})

test('命令创建拒绝路径、非法名称、重名和已有目录，保留原文件与选择', async () => {
  for (const name of ['', '..', '../outside', 'a/b', 'a\\b', 'C:\\tmp', 'a:b', 'a\nb', 'a\u0000', 'CON', 'nul.txt', 'LPT1', 'name.', 'x'.repeat(41)]) {
    await assert.rejects(projects.createLocalProject(name))
  }
  const created = await projects.createLocalProject('已有项目')
  await assert.rejects(projects.createLocalProject('已有项目'), /同名项目/)
  const existing = join(paths.PARALLAX_PATHS.projectWorkspacesDir, '已有目录')
  await mkdir(existing)
  await writeFile(join(existing, '保留.txt'), '原内容', 'utf8')
  await assert.rejects(projects.createLocalProject('已有目录'), /目录已存在/)
  assert.equal(await readFile(join(existing, '保留.txt'), 'utf8'), '原内容')
  await assert.rejects(projects.createLocalProject('无效实体', '../bot'), /Bot 标识无效/)
  assert.equal(projects.selectedProjectId(), created.id)
  assert.deepEqual(await projects.listProjects(), [created])
})

test('命令创建失败清理本次目录和配置，并发创建不丢记录', async () => {
  // 用目录占住配置文件位置，确定性模拟项目列表落盘失败。
  await mkdir(paths.PARALLAX_PATHS.projectFile, { recursive: true })
  await assert.rejects(projects.createLocalProject('失败项目'))
  assert.deepEqual(await readdir(paths.PARALLAX_PATHS.projectWorkspacesDir), [])
  assert.deepEqual(await readdir(paths.PARALLAX_PATHS.projectsDir), [])
  assert.equal(projects.selectedProjectId(), null)
  await rm(paths.PARALLAX_PATHS.projectFile, { recursive: true })
  const created = await Promise.all([
    projects.createLocalProject('并发甲'),
    projects.createLocalProject('并发乙', 'codex'),
    projects.createProject({ name: '表单项目' }),
  ])
  assert.deepEqual(await projects.listProjects(), created)
  const duplicate = await Promise.allSettled([
    projects.createLocalProject('同名并发'), projects.createLocalProject('同名并发'),
  ])
  assert.equal(duplicate.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(duplicate.filter((result) => result.status === 'rejected').length, 1)
})

test('项目增删改：名称必填、同名拒绝、跨重启保留三个字段', async () => {
  assert.equal((await projects.listProjects()).length, 0)
  await assert.rejects(projects.createProject({ name: '   ' }), /名称不能为空/)
  await assert.rejects(projects.createProject({ name: 'x'.repeat(41) }), /最多 40 字/)

  const created = await projects.createProject({
    name: 'Parallax',
    description: 'Electron + Vue 3 桌面 Agent',
    address: 'C:\\work\\parallax',
  })
  assert.match(created.id, /^[a-z0-9]{16}$/)
  assert.deepEqual(await projects.listProjects(), [created])
  await assert.rejects(projects.createProject({ name: 'Parallax' }), /已有同名项目/)

  const updated = await projects.updateProject(created.id, {
    name: 'Parallax 2',
    description: '',
    address: '',
  })
  // 改名不改 id：规范／记忆文件位置随 id 保持稳定
  assert.equal(updated.id, created.id)
  assert.equal(updated.description, '')
  assert.equal(updated.address, '')

  // 重新读文件（等价于重启后读盘），内容仍是三个用户字段
  const file = JSON.parse(await readFile(paths.PARALLAX_PATHS.projectFile, 'utf8')) as {
    version: number
    projects: Array<Record<string, unknown>>
  }
  assert.equal(file.version, 1)
  assert.deepEqual(Object.keys(file.projects[0]).sort(), ['address', 'description', 'id', 'name'])
  assert.deepEqual(await projects.listProjects(), [updated])
})

test('项目选择只在主进程内存：主 Agent 与 Bot 独立、重启后清空、删除项目清理', async () => {
  const a = await projects.createProject({ name: 'A' })
  const b = await projects.createProject({ name: 'B' })

  assert.deepEqual(await projects.projectPanelSnapshot('codex'), { projects: [a, b], selectedProjectId: null })
  await projects.selectProject('codex', a.id)
  await projects.selectProject('programer', b.id)
  assert.equal((await projects.projectPanelSnapshot()).selectedProjectId, null)
  await projects.selectProject(undefined, a.id)
  // 即使 Bot 名为 agent，也与主 Agent 使用不同的选择键
  await projects.selectProject('agent', b.id)
  assert.equal((await projects.projectPanelSnapshot()).selectedProjectId, a.id)
  assert.equal(projects.selectedProjectId('agent'), b.id)
  assert.equal(projects.selectedProjectId('codex'), a.id)
  assert.equal(projects.selectedProjectId('programer'), b.id)

  await assert.rejects(projects.selectProject('codex', '../evil'), /标识无效/)
  await assert.rejects(projects.selectProject('codex', 'aaaaaaaaaaaaaaaa'), /找不到项目/)

  await projects.selectProject('codex', null)
  assert.equal(projects.selectedProjectId('codex'), null)

  await projects.selectProject('codex', a.id)
  await projects.deleteProject(a.id)
  assert.equal(projects.selectedProjectId(), null)
  assert.equal(projects.selectedProjectId('codex'), null)
  assert.equal((await projects.projectPanelSnapshot('codex')).selectedProjectId, null)
  assert.deepEqual((await projects.listProjects()).map((item) => item.id), [b.id])

  // 重启语义：选择清零，项目列表保留
  await projects.selectProject(undefined, b.id)
  await projects.clearAllSelections()
  assert.equal(projects.selectedProjectId(), null)
  const afterRestart = await projects.projectPanelSnapshot('programer')
  assert.equal(afterRestart.selectedProjectId, null)
  assert.equal(afterRestart.projects.length, 1)
})

test('规范／记忆文件：按项目 id 定位、改地址不挪文件、删除项目连文件一起删', async () => {
  const project = await projects.createProject({ name: 'Doc', address: 'D:\\nowhere' })
  const file = join(home, 'projects', project.id, 'context.md')
  // 创建项目即建立空文件，查看与编辑始终有明确目标
  assert.equal(await readFile(file, 'utf8'), '')
  assert.equal((await projects.readProjectContext(project.id)).content, '')

  const saved = await projects.saveProjectContext(project.id, '使用中文注释与文档。\n')
  assert.equal(saved.content, '使用中文注释与文档。')
  assert.equal(saved.path, file)
  assert.ok(saved.updatedAt)

  await projects.updateProject(project.id, { name: 'Doc2', description: '', address: 'E:\\elsewhere' })
  assert.equal((await projects.readProjectContext(project.id)).content, '使用中文注释与文档。')

  // 允许清空正文，但与「文件不存在」区分
  assert.equal((await projects.saveProjectContext(project.id, '')).content, '')
  assert.equal(await readFile(file, 'utf8'), '')
  await assert.rejects(
    projects.saveProjectContext(project.id, 'x'.repeat(16_001)),
    /超过 16000 字符上限/,
  )

  await projects.deleteProject(project.id)
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
  await assert.rejects(projects.readProjectContext(project.id), /找不到项目/)
})

test('项目规范工具：按需加载、实体隔离、持久化与选择变化保护', async () => {
  const { ToolRegistry } = await import('../src/main/agent-runtime/tools/types')
  const { registerProjectTools } = await import('../src/main/agent-runtime/tools/project-tools')
  const registry = new ToolRegistry()
  registerProjectTools(registry)
  const context = { sessionId: 'test', requestId: 'test', entity: { kind: 'agent' as const } }
  const read = () => registry.execute('read_project_context', {}, context).then((result) => JSON.parse(String(result)))
  const update = (args: Record<string, unknown>) => registry.execute('update_project_context', args, context)
  assert.equal(registry.lazyIndex().length, 2)
  assert.equal(registry.definitions(false, true, new Set()).length, 0)
  assert.equal(registry.definitions(false, false).length, 0)
  await assert.rejects(read(), /未选择项目/)
  await assert.rejects(update({ projectId: 'unknown', content: '规范' }), /未选择项目/)
  const a = await projects.createProject({ name: '工具项目甲' })
  const b = await projects.createProject({ name: '工具项目乙' })
  await projects.selectProject(undefined, a.id)
  await projects.selectProject('codex', b.id)
  await projects.saveProjectContext(a.id, '保留规范\n旧规则')
  const snapshot = await read()
  assert.equal(snapshot.projectId, a.id)
  assert.equal(snapshot.content, '保留规范\n旧规则')
  const undoPaths: string[] = []
  const saved = JSON.parse(String(await registry.execute('update_project_context', {
    projectId: a.id, content: '保留规范\n中文新规则',
  }, {
    ...context,
    undo: {
      recordEdit: (path) => { undoPaths.push(path) },
      recordCreate: () => {}, recordDelete: () => {},
    },
  })))
  assert.equal(saved.ok, true)
  assert.deepEqual(undoPaths, [paths.projectContextFile(a.id)])
  assert.equal(await readFile(paths.projectContextFile(a.id), 'utf8'), '保留规范\n中文新规则\n')
  assert.equal((await projects.buildProjectBlock())?.context, '保留规范\n中文新规则')
  const botSnapshot = JSON.parse(String(await registry.execute('read_project_context', {}, {
    ...context, entity: { kind: 'bot', id: 'codex' }, allowedTools: ['read_project_context'],
  })))
  assert.equal(botSnapshot.projectId, b.id)
  await assert.rejects(update({ projectId: a.id }), /必须是字符串/)
  await assert.rejects(update({ projectId: a.id, content: null }), /必须是字符串/)
  await assert.rejects(update({ projectId: a.id, content: 'x'.repeat(16_001) }), /超过 16000/)
  assert.equal((await read()).content, '保留规范\n中文新规则')
  await projects.selectProject(undefined, b.id)
  await assert.rejects(update({ projectId: snapshot.projectId, content: '不应写入' }), /项目选择已变化/)
  assert.equal((await projects.readProjectContext(a.id)).content, '保留规范\n中文新规则')
  assert.equal((await projects.readProjectContext(b.id)).content, '')
  await projects.selectProject(undefined, a.id)
  await update({ projectId: a.id, content: '' })
  assert.equal(await readFile(paths.projectContextFile(a.id), 'utf8'), '')
})

test('递归监听：正文变化、新增改名删除、过滤噪声及释放', async () => {
  const { watchProjectDirectory } = await import('../src/main/services/project-watcher')
  const { registerFilesystemTools } = await import('../src/main/agent-runtime/tools/fs-tools')
  const { ToolRegistry } = await import('../src/main/agent-runtime/tools/types')
  const root = await mkdtemp(join(home, 'watch-'))
  await mkdir(join(root, 'src', 'nested'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  const file = join(root, 'src', 'nested', '中文.md')
  await writeFile(file, '原正文', 'utf8')
  const changes: ProjectDirChange[] = []
  let waiter: (() => void) | undefined
  const stop = watchProjectDirectory(root, (change) => { changes.push(change); waiter?.() })
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    if (predicate()) return
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { waiter = undefined; reject(new Error('等待目录变化超时')) }, 5000)
      waiter = () => {
        if (!predicate()) return
        clearTimeout(timeout)
        waiter = undefined
        resolve()
      }
    })
  }
  try {
    assert.throws(() => watchProjectDirectory('relative', () => {}), /绝对路径/)
    await writeFile(file, '最新中文正文', 'utf8')
    await waitFor(() => changes.some((change) => change.paths.includes('src/nested/中文.md')))
    assert.ok(changes.every((change) => change.directories?.length === 0))
    // 不依赖通知载荷保存正文，Agent 下一次真实 read 即读取磁盘最新内容。
    const registry = new ToolRegistry()
    registerFilesystemTools(registry)
    assert.match(String(await registry.execute('read', { path: file }, { sessionId: 'test', requestId: 'test' })), /最新中文正文/)
    changes.length = 0
    await Promise.all(Array.from({ length: 12 }, (_, i) => writeFile(join(root, 'src', 'nested', `${i}.txt`), '正文')))
    await waitFor(() => changes.some((change) => change.directories?.includes('src/nested')))
    assert.ok(changes.length < 12, '批量写入应合并通知')
    assert.ok(changes.every((change) => change.address === root))
    changes.length = 0
    await rename(file, join(root, 'src', 'nested', '新名字.md'))
    await waitFor(() => changes.some((change) => change.paths.includes('src/nested/新名字.md')))
    changes.length = 0
    await rm(join(root, 'src', 'nested', '新名字.md'))
    await waitFor(() => changes.some((change) => change.paths.includes('src/nested/新名字.md') && change.directories?.includes('src/nested')))
    // 等待同一磁盘操作的尾部事件收口，再检查被过滤目录。
    await new Promise((resolve) => setTimeout(resolve, 400))
    changes.length = 0
    await writeFile(join(root, 'node_modules', 'pkg', 'noise.js'), '噪声')
    await new Promise((resolve) => setTimeout(resolve, 650))
    assert.deepEqual(changes, [])
    stop()
    await writeFile(join(root, 'after-stop.txt'), '停止监听后')
    await new Promise((resolve) => setTimeout(resolve, 650))
    assert.deepEqual(changes, [])
  } finally {
    stop()
  }
})

test('目录监听：地址暂时不存在时自动恢复，并可取消待发送通知', async () => {
  const { watchProjectDirectory } = await import('../src/main/services/project-watcher')
  const parent = await mkdtemp(join(home, 'watch-retry-'))
  const root = join(parent, 'later')
  const changes: ProjectDirChange[] = []
  let recovered!: () => void
  const recovery = new Promise<void>((resolve) => { recovered = resolve })
  const stop = watchProjectDirectory(root, (change) => {
    changes.push(change)
    if (!change.error && change.directories === null) recovered()
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    assert.match(changes[0].error ?? '', /监听暂时中断/)
    await mkdir(root)
    await Promise.race([
      recovery,
      new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('监听未自动恢复')), 6000) }),
    ])
    changes.length = 0
    await writeFile(join(root, 'pending.txt'), '待合并通知')
    stop()
    await new Promise((resolve) => setTimeout(resolve, 650))
    assert.deepEqual(changes, [])
  } finally {
    if (timeout) clearTimeout(timeout)
    stop()
  }
})

test('目录读取：地址为空 / 非绝对路径 / 不存在 / 指向文件 / 正常一层 / 越界子路径', async () => {
  const root = join(home, 'proj')
  await mkdir(join(root, 'src', 'nested'), { recursive: true })
  await writeFile(join(root, 'readme.md'), '# hi', 'utf8')
  await writeFile(join(root, 'src', 'main.ts'), 'export {}', 'utf8')

  assert.equal((await projects.readProjectDir('')).status, 'empty')
  assert.equal((await projects.readProjectDir('relative/dir')).status, 'invalid')
  assert.equal((await projects.readProjectDir(join(home, 'missing'))).status, 'invalid')
  assert.equal((await projects.readProjectDir(join(root, 'readme.md'))).status, 'invalid')

  const top = await projects.readProjectDir(root)
  assert.equal(top.status, 'ok')
  // 目录在前、同类按名称排序，且不含隐藏项
  assert.deepEqual(top.nodes.map((node) => `${node.kind}:${node.name}`), [
    'directory:src', 'file:readme.md',
  ])

  const nested = await projects.readProjectDir(root, 'src')
  assert.equal(nested.status, 'ok')
  assert.deepEqual(nested.nodes.map((node) => node.path), ['src/nested', 'src/main.ts'])

  // 子路径不能跑出项目根目录
  const escape = await projects.readProjectDir(root, '../..')
  assert.equal(escape.status, 'invalid')
  assert.match(escape.message ?? '', /子路径无效/)
})

test('项目上下文块：无选择不注入、空描述省略、目录内容不进入上下文', async () => {
  assert.equal(await projects.buildProjectBlock('codex'), null)

  const root = join(home, 'proj2')
  await mkdir(join(root, 'secret-dir'), { recursive: true })
  const project = await projects.createProject({
    name: 'Parallax',
    description: '桌面 Agent',
    address: root,
  })
  await projects.selectProject('codex', project.id)
  await projects.saveProjectContext(project.id, '使用中文注释。')

  const block = await projects.buildProjectBlock('codex')
  assert.ok(block)
  assert.equal(block.projectId, project.id)
  assert.equal(block.context, '使用中文注释。')
  const text = projects.formatProjectBlock(block)
  assert.match(text, /^当前项目\n名称：Parallax\n描述：桌面 Agent\n地址：/u)
  assert.match(text, /项目规范／记忆：\n使用中文注释。$/u)
  // 目录树只用于浏览，不进入上下文
  assert.ok(!text.includes('secret-dir'))

  // 只清空规范／记忆时省略该段
  await projects.saveProjectContext(project.id, '')
  const bare = projects.formatProjectBlock(await projects.buildProjectBlock('codex') as NonNullable<Awaited<ReturnType<typeof projects.buildProjectBlock>>>)
  assert.ok(!bare.includes('项目规范／记忆：'))

  // 描述留空时不出现「描述：」空行
  await projects.updateProject(project.id, { name: 'Parallax', description: '', address: root })
  const noDesc = projects.formatProjectBlock(await projects.buildProjectBlock('codex') as NonNullable<Awaited<ReturnType<typeof projects.buildProjectBlock>>>)
  assert.ok(!noDesc.includes('描述：'))

  // 其他 Bot 有自己的选择，互不影响
  assert.equal(await projects.buildProjectBlock('programer'), null)
})

test('主 Agent 上下文随项目切换、规范编辑及取消选择更新，Bot 选择互不影响', async () => {
  const { AgentRuntime } = await import('../src/main/agent-runtime/agent/runtime')
  const { ToolRegistry } = await import('../src/main/agent-runtime/tools/types')
  const runtime = new AgentRuntime(new ToolRegistry())
  const config = { url: 'http://unused', apiKey: 'test', model: 'test' }
  const projectBlocks = async () => (await runtime.previewMessages('agent', config))
    .filter((message) => message.role === 'system' && typeof message.content === 'string'
      && message.content.startsWith('当前项目\n'))
    .map((message) => message.content)
  try {
    assert.deepEqual(await projectBlocks(), [])
    const a = await projects.createProject({ name: '主项目' })
    const b = await projects.createProject({ name: '另一项目' })
    await projects.selectProject('codex', b.id)
    await projects.selectProject(undefined, a.id)
    await projects.saveProjectContext(a.id, '主项目规范')
    assert.deepEqual(await projectBlocks(), ['当前项目\n名称：主项目\n\n项目规范／记忆：\n主项目规范'])
    await projects.saveProjectContext(a.id, '修改后的规范')
    assert.deepEqual(await projectBlocks(), ['当前项目\n名称：主项目\n\n项目规范／记忆：\n修改后的规范'])
    await projects.selectProject(undefined, b.id)
    assert.deepEqual(await projectBlocks(), ['当前项目\n名称：另一项目'])
    await projects.selectProject(undefined, null)
    assert.deepEqual(await projectBlocks(), [])
    assert.equal(projects.selectedProjectId('codex'), b.id)
  } finally {
    const { closeMemoryStore } = await import('../src/main/agent-runtime/services/memory/memory-store')
    await closeMemoryStore()
  }
})
