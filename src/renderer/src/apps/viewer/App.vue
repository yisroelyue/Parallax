<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import ToastViewport from '../../components/ToastViewport.vue'
import MarkdownView from '@renderer/components/MarkdownView.vue'
import { IPC } from '@shared/channels'
import type { ViewerMode } from '@shared/types'
import { readFile, writeFile } from './api'

/**
 * viewer 主页面：读文件 → 阅读模式 MarkdownView / 编辑模式 textarea。
 * 模式经顶栏按钮切换；两种模式共用同一份
 * 内容 text，编辑实时生效，切回阅读即渲染当前草稿；Ctrl+S 保存写回原文件，
 * 有未保存修改时关窗先拦下并弹自绘确认条。
 */
const props = defineProps<{ filePath: string | null }>()

const text = ref('')
/** 已保存基线：dirty = text 与它不一致 */
const saved = ref('')
const error = ref('')
const fileName = ref('')
const loading = ref(true)
/** 阅读与编辑共用文档内容。 */
const mode = ref<ViewerMode>('read')
const menuOpen = ref(false)
const menuRoot = ref<HTMLElement | null>(null)
/** 保存失败的临时提示（读失败走 error 占位，保存失败要保留编辑现场） */
const saveError = ref('')
const showCloseConfirm = ref(false)
/** 用户在确认条选「放弃修改」后置位，beforeunload 放行 */
const forceClose = ref(false)
const maximized = ref(false)
let offMaximizedChanged: (() => void) | null = null
const minimizeWindow = (): void => { void window.parallax.invoke(IPC.windowMinimize) }
const toggleMaximizeWindow = (): void => { void window.parallax.invoke(IPC.windowToggleMaximize) }
const closeWindow = (): void => { void window.parallax.invoke(IPC.windowClose) }

const dirty = computed(() => text.value !== saved.value)
/** 脏标记以 ● 前缀体现在窗口标题上（Electron 自动同步 document.title） */
const title = computed(
  () => (dirty.value ? '● ' : '') + (fileName.value || props.filePath || 'Markdown Viewer'),
)

watchEffect(() => {
  document.title = title.value
})

function closeMenuOutside(event: PointerEvent): void {
  if (!menuRoot.value?.contains(event.target as Node)) menuOpen.value = false
}

function handleKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault()
    void openFile()
    return
  }
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
  // 无条件拦掉浏览器默认「保存网页」；没文件或没改动时静默忽略
  event.preventDefault()
  if (props.filePath && dirty.value) void save()
}

/** 有未保存修改时拦下关闭/重载，弹自绘确认条（保存并关闭/放弃修改/取消） */
function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (forceClose.value || !dirty.value) return
  event.preventDefault()
  event.returnValue = false
  showCloseConfirm.value = true
}

async function save(): Promise<boolean> {
  if (!props.filePath) {
    saveError.value = '未关联文件，无法保存'
    return false
  }
  const result = await writeFile(props.filePath, text.value)
  if (result.ok) {
    saved.value = text.value
    saveError.value = ''
    return true
  }
  saveError.value = result.error
  return false
}

/** 空态「打开文件」：主进程弹选择器，选中后本窗口重载为该文件；有草稿时先提示。 */
async function openFile(): Promise<void> {
  menuOpen.value = false
  if (dirty.value) {
    saveError.value = '有未保存的内容，请先处理后再打开新文件'
    return
  }
  await window.parallax?.invoke(IPC.viewerOpenFile)
}

async function saveAndClose(): Promise<void> {
  if (await save()) window.close()
}

function discardAndClose(): void {
  forceClose.value = true
  window.close()
}

onMounted(async () => {
  offMaximizedChanged = window.parallax?.on(IPC.windowMaximizedChanged, (value) => {
    maximized.value = Boolean(value)
  }) ?? null
  document.addEventListener('pointerdown', closeMenuOutside)
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', handleBeforeUnload)
  if (!props.filePath) {
    loading.value = false
    return
  }
  try {
    const result = await readFile(props.filePath)
    if (result.ok) {
      fileName.value = result.fileName
      text.value = result.content
      saved.value = result.content
    } else {
      error.value = result.error
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  offMaximizedChanged?.()
  document.removeEventListener('pointerdown', closeMenuOutside)
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>

<template>
  <div class="viewer-page" :class="{ maximized }">
    <header class="viewer-header">
      <span ref="menuRoot" class="viewer-menu-root">
        <button type="button" class="viewer-menu-button" title="菜单" aria-label="菜单" aria-haspopup="menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button>
        <span v-if="menuOpen" class="viewer-menu" role="menu">
          <button type="button" role="menuitem" @click="openFile">打开</button>
        </span>
      </span>
      <span class="viewer-app">Markdown</span>
      <span v-if="fileName" class="viewer-title" :title="title">{{ title }}</span>
      <span class="viewer-actions">
        <button type="button" class="viewer-tool" :title="mode === 'read' ? '切换到编辑模式' : '切换到阅读模式'" @click="mode = mode === 'read' ? 'edit' : 'read'">{{ mode === 'read' ? '阅读' : '编辑' }}</button>
        <button v-if="dirty" type="button" class="viewer-tool" title="保存（Ctrl+S）" @click="save">保存</button>
      </span>
      <span class="viewer-window-controls">
        <button type="button" class="viewer-window-button" title="最小化" @click="minimizeWindow"><svg viewBox="0 0 24 24"><path d="M5 12h14" /></svg></button>
        <button type="button" class="viewer-window-button" title="最大化 / 还原" @click="toggleMaximizeWindow"><svg viewBox="0 0 24 24"><path d="M4 8V6a2 2 0 0 1 2-2h2M4 16v2a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v2M16 20h2a2 2 0 0 0 2-2v-2" /></svg></button>
        <button type="button" class="viewer-window-button close" title="关闭" @click="closeWindow"><svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </span>
    </header>
    <main class="viewer-body">
      <div v-if="loading" class="viewer-placeholder">正在读取文件…</div>
      <div v-else-if="error" class="viewer-placeholder viewer-error">{{ error }}</div>
      <MarkdownView v-else-if="mode === 'read' && text" :text="text" />
      <div v-else-if="mode === 'read'" class="viewer-placeholder">
        <p class="viewer-placeholder-text">未指定要打开的 Markdown 文件</p>
        <button type="button" class="viewer-btn viewer-btn-primary" @click="openFile">
          打开文件
        </button>
      </div>
      <textarea v-else v-model="text" class="viewer-editor" spellcheck="false"></textarea>
    </main>
    <!-- 保存失败提示：保留编辑现场，点击关闭 -->
    <div v-if="saveError" class="viewer-save-error" @click="saveError = ''">{{ saveError }}</div>
    <!-- 关闭确认：有未保存修改时由 beforeunload 弹出 -->
    <div v-if="showCloseConfirm" class="viewer-close-confirm">
      <div class="viewer-close-card">
        <p class="viewer-close-text">有未保存的修改，要如何处理？</p>
        <div class="viewer-close-actions">
          <button
            type="button"
            class="viewer-btn viewer-btn-primary"
            @click="saveAndClose"
          >
            保存并关闭
          </button>
          <button type="button" class="viewer-btn viewer-btn-danger" @click="discardAndClose">
            放弃修改
          </button>
          <button type="button" class="viewer-btn" @click="showCloseConfirm = false">取消</button>
        </div>
      </div>
    </div>
    <ToastViewport />
  </div>
</template>

<style scoped src="./viewer.css"></style>
