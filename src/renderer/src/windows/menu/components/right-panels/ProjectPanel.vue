<script setup lang="ts">
/**
 * 项目区：联系人列表下方的项目面板。
 *
 * 数据链路全部走主进程 `projects:*` IPC：项目列表全局共享，主 Agent 与每个 Bot 各自一份运行时选择；
 * 面板只做展示与选择，目录树按需逐层读取，项目地址不参与工具参数或工作目录。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type {
  Project,
  ProjectDirChange,
  ProjectDirNode,
  ProjectDirSnapshot,
  ProjectPanelSnapshot,
} from '@shared/project-protocol'
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconFile,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconInfoCircle,
  IconLock,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-vue'
import { showToast } from '../../../../services/toast'
import ProjectFormDialog from '../ProjectFormDialog.vue'
import ProjectContextDialog from '../ProjectContextDialog.vue'

const props = defineProps<{ activeEntityKey: string }>()

const snapshot = ref<ProjectPanelSnapshot>({ projects: [], selectedProjectId: null })
const loading = ref(true)
const loadError = ref('')
const menuOpen = ref(false)
const selectWrap = ref<HTMLElement | null>(null)

/** 点击菜单及其入口之外的位置时收起，不阻断目标本身的操作。 */
function closeMenuOutside(event: Event): void {
  if (!menuOpen.value) return
  const wrap = selectWrap.value
  if (wrap && event.composedPath().includes(wrap)) return
  menuOpen.value = false
}

function closeMenu(): void {
  menuOpen.value = false
}
const formTarget = ref<Project | null>(null)
const formOpen = ref(false)
const contextProject = ref<Project | null>(null)

/** 目录树状态：按相对路径缓存各层节点，展开时才读取。 */
const dirRoot = ref<ProjectDirSnapshot | null>(null)
const dirChildren = reactive(new Map<string, ProjectDirNode[]>())
const dirErrors = reactive(new Map<string, string>())
const expanded = reactive(new Set<string>())
const dirLoading = ref(false)
let treeEpoch = 0
let loadEpoch = 0
let disposed = false
let layerRequestSerial = 0
const layerRequests = new Map<string, number>()
const pendingLayers = new Set<string>()
let updatingLayers = false

const botId = computed(() => (props.activeEntityKey.startsWith('bot:')
  ? props.activeEntityKey.slice(4)
  : ''))
const current = computed<Project | null>(
  () => snapshot.value.projects.find((item) => item.id === snapshot.value.selectedProjectId) ?? null,
)

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

async function load(): Promise<void> {
  const epoch = ++loadEpoch
  const entity = props.activeEntityKey
  loading.value = true
  loadError.value = ''
  try {
    const result = await window.parallax.projects.panel(botId.value || undefined)
    if (disposed || epoch !== loadEpoch || entity !== props.activeEntityKey) return
    snapshot.value = result
    await refreshDir()
  } catch (value) {
    if (disposed || epoch !== loadEpoch) return
    loadError.value = `项目读取失败：${errorText(value)}`
  } finally {
    if (epoch === loadEpoch) loading.value = false
  }
}

/** 删除已消失或已改为文件的目录缓存，包括其所有后代。 */
function pruneChildren(relative: string, nodes: ProjectDirNode[]): void {
  const directories = new Set(nodes.filter((node) => node.kind === 'directory').map((node) => node.path))
  const known = new Set([...dirChildren.keys(), ...dirErrors.keys(), ...expanded, ...layerRequests.keys()])
  for (const path of known) {
    if (!path) continue
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (parent !== relative || directories.has(path)) continue
    for (const child of known) {
      if (child === path || child.startsWith(`${path}/`)) {
        dirChildren.delete(child)
        dirErrors.delete(child)
        expanded.delete(child)
        layerRequests.delete(child)
      }
    }
  }
}

/** 每层只接受最新请求，项目切换后的旧结果不写回。 */
async function readLayer(relative = ''): Promise<void> {
  const project = current.value
  if (!project) return
  const epoch = treeEpoch
  const entity = props.activeEntityKey
  const request = ++layerRequestSerial
  layerRequests.set(relative, request)
  let result: ProjectDirSnapshot
  try {
    result = await window.parallax.projects.dir(project.address, relative || undefined)
  } catch (value) {
    result = { status: 'error', address: project.address, nodes: [], message: errorText(value) }
  }
  if (disposed || epoch !== treeEpoch || entity !== props.activeEntityKey
    || current.value?.id !== project.id || current.value.address !== project.address
    || layerRequests.get(relative) !== request) return
  if (!relative) dirRoot.value = result
  if (result.status === 'ok') {
    if (relative) dirChildren.set(relative, result.nodes)
    dirErrors.delete(relative)
    pruneChildren(relative, result.nodes)
  } else if (relative) {
    dirChildren.delete(relative)
    dirErrors.set(relative, result.message ?? '目录读取失败')
  }
}

/** 重新读取当前项目的根层目录；切换项目或地址变化时重置展开状态。 */
async function refreshDir(): Promise<void> {
  const epoch = ++treeEpoch
  pendingLayers.clear()
  layerRequests.clear()
  dirChildren.clear()
  dirErrors.clear()
  expanded.clear()
  const project = current.value
  if (!project) {
    dirRoot.value = null
    dirLoading.value = false
    return
  }
  dirRoot.value = null
  dirLoading.value = true
  try {
    await readLayer()
  } finally {
    if (epoch === treeEpoch) dirLoading.value = false
  }
}

/** 合并在途刷新；仅重读可见层级，已折叠层级下次展开时读取。 */
async function drainLayers(): Promise<void> {
  if (updatingLayers) return
  updatingLayers = true
  try {
    while (!disposed && pendingLayers.size) {
      const layers = [...pendingLayers].sort((a, b) => a.split('/').length - b.split('/').length)
      pendingLayers.clear()
      for (const relative of layers) {
        if (!relative || expanded.has(relative)) await readLayer(relative)
      }
    }
  } finally {
    updatingLayers = false
  }
}

function onDirectoryChange(change: ProjectDirChange): void {
  if (disposed || change.address !== current.value?.address) return
  if (change.error) showToast(change.error, 'error')
  const layers = change.directories ?? ['', ...dirChildren.keys(), ...expanded, ...layerRequests.keys()]
  for (const relative of layers) {
    if (relative && !expanded.has(relative)) {
      dirChildren.delete(relative)
      dirErrors.delete(relative)
      layerRequests.delete(relative)
    } else {
      pendingLayers.add(relative)
    }
  }
  void drainLayers()
}

function watchDirectory(): void {
  void window.parallax.projects.watchDir(current.value?.address || null).catch((value) => {
    if (!disposed) showToast(`项目目录监听失败：${errorText(value)}`, 'error')
  })
}

/** 窗口重新获得焦点时重建监听并校准可见层级，补偿休眠或系统丢失的事件。 */
function resyncDirectory(): void {
  const address = current.value?.address
  if (!address) return
  watchDirectory()
  onDirectoryChange({ address, paths: [], directories: null })
}

async function toggleFolder(node: ProjectDirNode): Promise<void> {
  if (expanded.has(node.path)) {
    expanded.delete(node.path)
    return
  }
  expanded.add(node.path)
  if (dirChildren.has(node.path)) return
  await readLayer(node.path)
}

interface TreeRow {
  node: ProjectDirNode
  depth: number
}

/** 把已展开的层级摊平成行，避免在模板里写递归组件。 */
const treeRows = computed<TreeRow[]>(() => {
  const rows: TreeRow[] = []
  const walk = (nodes: ProjectDirNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ node, depth })
      if (node.kind === 'directory' && expanded.has(node.path)) {
        walk(dirChildren.get(node.path) ?? [], depth + 1)
      }
    }
  }
  walk(dirRoot.value?.status === 'ok' ? dirRoot.value.nodes : [], 0)
  return rows
})

const dirNotice = computed(() => {
  const root = dirRoot.value
  if (!root || root.status === 'ok') return null
  if (root.status === 'empty') {
    return { tone: 'info' as const, title: '地址为空', message: '未设置目录地址。补充本地文件夹路径后即可浏览目录。' }
  }
  if (root.status === 'invalid') {
    return {
      tone: 'warn' as const,
      title: '不是可访问的本地文件夹',
      message: `${root.message ?? '路径不存在'}。可修改地址，或换一个目录后重试。`,
      detail: root.address,
    }
  }
  return {
    tone: 'error' as const,
    title: '无法读取该目录',
    message: '目录存在但读取失败，通常是没有访问权限。聊天不受影响。',
    detail: root.message ?? '',
  }
})

async function selectProject(projectId: string | null): Promise<void> {
  menuOpen.value = false
  try {
    snapshot.value = await window.parallax.projects.select(botId.value || undefined, projectId)
    await refreshDir()
  } catch (value) {
    showToast(`切换项目失败：${errorText(value)}`, 'error')
  }
}

function openCreate(): void {
  menuOpen.value = false
  formTarget.value = null
  formOpen.value = true
}

function openEdit(project: Project): void {
  menuOpen.value = false
  formTarget.value = project
  formOpen.value = true
}

async function removeProject(project: Project): Promise<void> {
  if (!window.confirm(`确定删除项目「${project.name}」？选择该项目的主 Agent／Bot 会变回「无项目」，规范／记忆文件一并删除。`)) return
  try {
    await window.parallax.projects.remove(project.id)
    await load()
    showToast(`已删除项目：${project.name}`)
  } catch (value) {
    showToast(`删除失败：${errorText(value)}`, 'error')
  }
}

function openContext(project: Project): void {
  contextProject.value = project
}

async function openAddress(): Promise<void> {
  const project = current.value
  if (!project) return
  const ok = await window.parallax.projects.openDir(project.address).catch(() => false)
  if (!ok) showToast('无法打开该目录，请检查地址是否有效', 'error')
}

async function afterFormSaved(): Promise<void> {
  formOpen.value = false
  await load()
}

async function afterContextClosed(): Promise<void> {
  contextProject.value = null
}

let unsubscribe: (() => void) | undefined
let unsubscribeDir: (() => void) | undefined

watch(() => current.value?.address, watchDirectory)

watch(() => props.activeEntityKey, () => {
  menuOpen.value = false
  void load()
})

onMounted(() => {
  window.addEventListener('pointerdown', closeMenuOutside, true)
  window.addEventListener('click', closeMenuOutside, true)
  window.addEventListener('blur', closeMenu)
  window.addEventListener('focus', resyncDirectory)
  unsubscribeDir = window.parallax.projects.onDirChanged(onDirectoryChange)
  void load()
  unsubscribe = window.parallax.projects.onChanged(() => { void load() })
})

onBeforeUnmount(() => {
  disposed = true
  ++treeEpoch
  ++loadEpoch
  window.removeEventListener('pointerdown', closeMenuOutside, true)
  window.removeEventListener('click', closeMenuOutside, true)
  window.removeEventListener('blur', closeMenu)
  window.removeEventListener('focus', resyncDirectory)
  unsubscribe?.()
  unsubscribeDir?.()
  void window.parallax.projects.watchDir(null).catch(() => undefined)
})
</script>

<template>
  <section class="panel-surface project-panel" :class="{ 'is-compact': !current }"
           aria-label="项目区" @keydown.esc="menuOpen = false">
    <div ref="selectWrap" class="project-select-wrap">
      <button class="project-select" :class="{ 'is-empty': !current }" type="button"
              aria-haspopup="menu" :aria-expanded="menuOpen"
              :title="current ? current.name : '无项目'"
              @click="menuOpen = !menuOpen">
        <IconFolder :size="15" :stroke-width="1.8" aria-hidden="true"/>
        <span class="project-select-name">{{ current?.name ?? '无项目' }}</span>
        <IconChevronDown class="project-select-chev" :size="15" :stroke-width="1.8" aria-hidden="true"/>
      </button>

      <div v-if="menuOpen" class="project-menu" role="menu" aria-label="切换项目">
        <div v-for="project in snapshot.projects" :key="project.id" class="project-menu-row"
             :class="{ 'is-on': project.id === snapshot.selectedProjectId }" role="menuitem"
             tabindex="0" @click="selectProject(project.id)"
             @keydown.enter.prevent="selectProject(project.id)">
          <IconCheck class="project-menu-check" :size="14" :stroke-width="2.2" aria-hidden="true"/>
          <span class="project-menu-text">
            <b>{{ project.name }}</b>
            <small>{{ project.description || '无描述' }}</small>
          </span>
          <span class="project-menu-acts">
            <button type="button" title="编辑项目" aria-label="编辑项目" @click.stop="openEdit(project)">
              <IconPencil :size="13" :stroke-width="1.8" aria-hidden="true"/>
            </button>
            <button type="button" class="danger" title="删除项目" aria-label="删除项目"
                    @click.stop="removeProject(project)">
              <IconTrash :size="13" :stroke-width="1.8" aria-hidden="true"/>
            </button>
          </span>
        </div>
        <div v-if="snapshot.projects.length" class="project-menu-sep" aria-hidden="true"/>
        <div class="project-menu-row project-menu-none" :class="{ 'is-on': !snapshot.selectedProjectId }"
             role="menuitem" tabindex="0" @click="selectProject(null)"
             @keydown.enter.prevent="selectProject(null)">
          <IconCheck class="project-menu-check" :size="14" :stroke-width="2.2" aria-hidden="true"/>
          <span class="project-menu-text"><b>无项目</b><small>不附加任何项目资料</small></span>
        </div>
        <div class="project-menu-sep" aria-hidden="true"/>
        <div class="project-menu-row project-menu-new" role="menuitem" tabindex="0"
             @click="openCreate" @keydown.enter.prevent="openCreate">
          <IconPlus :size="14" :stroke-width="1.8" aria-hidden="true"/>
          <span class="project-menu-text"><b>新建项目</b></span>
        </div>
      </div>
    </div>

    <p v-if="loading" class="project-hint">读取中…</p>
    <p v-else-if="loadError" class="project-hint is-error">{{ loadError }}</p>

    <!-- 已选择项目 -->
    <div v-else-if="current" class="project-body">
      <div class="project-actions" role="group" aria-label="项目操作">
        <button class="project-context-btn" type="button" title="规范／记忆" aria-label="规范／记忆"
                @click="openContext(current)">
          <IconFileText :size="17" :stroke-width="1.8" aria-hidden="true"/>
        </button>
        <button class="project-context-btn" type="button" title="打开目录" aria-label="打开目录"
                :disabled="!current.address" @click="openAddress">
          <IconFolderOpen :size="17" :stroke-width="1.8" aria-hidden="true"/>
        </button>
        <button class="project-context-btn" type="button" title="编辑项目资料" aria-label="编辑项目资料"
                @click="openEdit(current)">
          <IconPencil :size="17" :stroke-width="1.8" aria-hidden="true"/>
        </button>
      </div>

      <div v-if="dirNotice" class="project-notice" :class="'is-' + dirNotice.tone" role="status">
        <IconInfoCircle v-if="dirNotice.tone === 'info'" :size="14" :stroke-width="1.8" aria-hidden="true"/>
        <IconAlertTriangle v-else-if="dirNotice.tone === 'warn'" :size="14" :stroke-width="1.8" aria-hidden="true"/>
        <IconLock v-else :size="14" :stroke-width="1.8" aria-hidden="true"/>
        <div class="project-notice-body">
          <b>{{ dirNotice.title }}</b>
          <span v-if="dirNotice.detail" class="project-notice-detail">{{ dirNotice.detail }}</span>
          <p>{{ dirNotice.message }}</p>
          <div class="project-notice-acts">
            <button v-if="dirNotice.tone !== 'info'" type="button" @click="refreshDir">重新读取</button>
            <button type="button" @click="openEdit(current)">编辑地址</button>
          </div>
        </div>
      </div>

      <ul v-else-if="dirRoot" class="project-tree" :class="{ 'is-loading': dirLoading }">
        <li v-for="row in treeRows" :key="row.node.path">
          <div class="project-row" :class="row.node.kind"
               :style="{ paddingLeft: `${4 + row.depth * 13}px` }"
               :title="row.node.name"
               :role="row.node.kind === 'directory' ? 'button' : undefined"
               :tabindex="row.node.kind === 'directory' ? 0 : -1"
               @click="row.node.kind === 'directory' && toggleFolder(row.node)"
               @keydown.enter.prevent="row.node.kind === 'directory' && toggleFolder(row.node)">
            <IconChevronDown v-if="row.node.kind === 'directory'" class="project-row-chev"
                             :class="{ 'is-closed': !expanded.has(row.node.path) }"
                             :size="12" :stroke-width="1.8" aria-hidden="true"/>
            <span v-else class="project-row-chev-spacer" aria-hidden="true"/>
            <IconFolder v-if="row.node.kind === 'directory'" :size="13" :stroke-width="1.6" aria-hidden="true"/>
            <IconFile v-else :size="13" :stroke-width="1.6" aria-hidden="true"/>
            <span class="project-row-name">{{ row.node.name }}</span>
          </div>
          <p v-if="dirErrors.has(row.node.path)" class="project-row-error" :style="{ paddingLeft: `${17 + row.depth * 13}px` }">
            {{ dirErrors.get(row.node.path) }}
          </p>
        </li>
        <li v-if="!treeRows.length" class="project-tree-empty">空目录</li>
      </ul>
    </div>

    <ProjectFormDialog v-if="formOpen" :project="formTarget" @close="formOpen = false"
                       @saved="afterFormSaved"/>
    <ProjectContextDialog v-if="contextProject" :project="contextProject"
                          @close="afterContextClosed"/>
  </section>
</template>

<style scoped>
.project-panel {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  box-sizing: border-box;
  height: 46%;
  min-height: 232px;
  padding: 8px 10px 6px;
  border-top: 1px solid var(--agent-rule);
  border-radius: 0 0 0 var(--radius-window);
  overflow: visible;
}

.project-select-wrap { position: relative; flex: none; }

/* 无项目时仅保留选择入口；菜单向上展开，避免被面板底部裁切。 */
.project-panel.is-compact { height: auto; min-height: 0; }
.project-panel.is-compact .project-menu { top: auto; bottom: calc(100% + 4px); }

.project-select {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 30px;
  gap: 7px;
  margin: 0;
  padding: 5px 8px;
  border: 1px solid var(--agent-rule);
  border-radius: var(--radius-control);
  background: var(--agent-surface);
  color: var(--agent-ink);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.project-select:hover { border-color: var(--ok); }
.project-select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.project-select.is-empty { border-style: dashed; color: var(--agent-muted); }
.project-select-name { flex: 1; min-width: 0; overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.project-select.is-empty .project-select-name { font-weight: 500; }
.project-select-chev { flex: none; color: var(--agent-faint); transition: transform var(--duration-fast) var(--ease-standard); }
.project-select[aria-expanded='true'] .project-select-chev { transform: rotate(180deg); }

.project-menu {
  position: absolute;
  z-index: 40;
  top: calc(100% + 4px);
  right: 0;
  left: 0;
  max-height: 320px;
  padding: 5px;
  overflow: auto;
  border: 1px solid var(--agent-rule);
  border-radius: var(--radius-card);
  background: var(--agent-surface);
  box-shadow: var(--shadow-pop);
}

.project-menu-row {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 7px;
  padding: 6px 7px;
  border-radius: var(--radius-control);
  cursor: pointer;
}

.project-menu-row:hover, .project-menu-row:focus-visible { background: var(--hover); outline: none; }
.project-menu-check { flex: none; color: var(--ok); visibility: hidden; }
.project-menu-row.is-on .project-menu-check { visibility: visible; }
.project-menu-text { flex: 1; min-width: 0; }
.project-menu-text b { display: block; overflow: hidden; color: var(--agent-ink); font-size: 12px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.project-menu-text small { display: block; overflow: hidden; color: var(--agent-faint); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.project-menu-acts { display: none; flex: none; gap: 2px; }
.project-menu-row:hover .project-menu-acts, .project-menu-row:focus-within .project-menu-acts { display: flex; }
.project-menu-acts button {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: var(--radius-tag);
  background: transparent;
  color: var(--agent-muted);
  cursor: pointer;
}
.project-menu-acts button:hover { background: var(--agent-raised); color: var(--agent-ink); }
.project-menu-acts button.danger:hover { background: var(--danger-soft); color: var(--danger); }
.project-menu-sep { height: 1px; margin: 4px 5px; background: var(--agent-rule); }
.project-menu-new { color: var(--ok); font-size: 12px; font-weight: 600; }
.project-menu-new:hover { background: var(--ok-soft); }
.project-menu-foot { margin: 4px 0 0; padding: 5px 7px 2px; border-top: 1px dashed var(--agent-rule); color: var(--agent-faint); font-size: 9.5px; line-height: 1.5; }

.project-hint { margin: 8px 2px; color: var(--agent-muted); font-size: 11px; }
.project-hint.is-error { color: var(--danger); }

.project-body { display: flex; flex: 1; flex-direction: column; min-height: 0; padding-top: 6px; }

.project-actions { display: flex; flex: none; align-items: center; gap: 4px; margin-top: 1px; }
.project-context-btn {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-tag);
  background: transparent;
  color: var(--agent-muted);
  font-size: 10.5px;
  cursor: pointer;
}
.project-context-btn:hover { background: var(--hover); color: var(--agent-ink); }
.project-context-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.project-context-btn:disabled { opacity: 0.4; cursor: default; }
.project-context-btn:disabled:hover { background: transparent; color: var(--agent-muted); }

.project-notice {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 7px;
  margin-top: 6px;
  padding: 8px 9px;
  overflow: auto;
  border: 1px solid var(--agent-rule);
  border-radius: var(--radius-tag);
  background: var(--agent-raised);
  color: var(--agent-muted);
}
.project-notice > :deep(svg) { flex: none; margin-top: 1px; }
.project-notice.is-warn { color: var(--run); }
.project-notice.is-error { color: var(--danger); }
.project-notice-body { min-width: 0; font-size: 10.5px; line-height: 1.55; }
.project-notice-body b { display: block; color: var(--agent-ink); font-size: 11px; }
.project-notice-detail { display: block; overflow: hidden; margin: 2px 0; font-family: var(--font-code); text-overflow: ellipsis; white-space: nowrap; }
.project-notice-body p { margin: 2px 0 0; color: var(--agent-muted); }
.project-notice-acts { display: flex; gap: 6px; margin-top: 6px; }
.project-notice-acts button {
  padding: 2px 8px;
  border: 1px solid var(--agent-rule);
  border-radius: var(--radius-tag);
  background: var(--agent-surface);
  color: var(--agent-body);
  font-size: 10.5px;
  cursor: pointer;
}
.project-notice-acts button:hover { border-color: var(--ok); color: var(--agent-ink); }

.project-tree {
  flex: 1;
  min-height: 72px;
  margin: 2px 0 0;
  padding: 2px 2px 4px 0;
  overflow: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--agent-rule);
  list-style: none;
}
.project-tree.is-loading { opacity: 0.6; }
.project-row {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 5px;
  height: 22px;
  padding-right: 4px;
  border-radius: var(--radius-tag);
  color: var(--agent-body);
  font-size: 14px;
  cursor: default;
}
.project-row.directory { color: var(--agent-ink); cursor: pointer; }
.project-row.directory:hover { background: var(--hover); }
.project-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.project-row :deep(svg) { flex: none; color: var(--agent-faint); }
.project-row.directory :deep(svg) { color: var(--agent-muted); }
.project-row-chev { transition: transform var(--duration-fast) var(--ease-standard); }
.project-row-chev.is-closed { transform: rotate(-90deg); }
.project-row-chev-spacer { width: 12px; flex: none; }
.project-row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-row-error { margin: 0; color: var(--danger); font-size: 10px; }
.project-tree-empty { padding: 8px 6px; color: var(--agent-faint); font-size: 11px; }

.project-empty { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; min-height: 0; gap: 5px; padding: 8px 10px; text-align: center; }
.project-empty-icon { display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: 2px; border-radius: var(--radius-card); background: var(--agent-raised); color: var(--agent-faint); }
.project-empty h3 { margin: 0; color: var(--agent-ink); font-size: 12.5px; font-weight: 600; }
.project-empty p { max-width: 240px; margin: 0; color: var(--agent-muted); font-size: 10.5px; line-height: 1.65; }
.project-empty-btn {
  margin-top: 4px;
  padding: 4px 10px;
  border: 1px solid var(--agent-rule);
  border-radius: var(--radius-control);
  background: var(--agent-surface);
  color: var(--agent-body);
  font-size: 11px;
  cursor: pointer;
}
.project-empty-btn:hover { border-color: var(--ok); color: var(--agent-ink); }

.project-foot {
  display: flex;
  flex: none;
  align-items: center;
  gap: 5px;
  margin: 4px 0 0;
  padding-top: 4px;
  border-top: 1px solid var(--agent-rule);
  color: var(--agent-faint);
  font-size: 10px;
}
.project-foot :deep(svg) { flex: none; }

/* 窗口变矮时先压缩项目区：目录树保底高度不变 */
@media (max-height: 660px) {
  .project-panel { height: 40%; min-height: 180px; }
}
</style>
