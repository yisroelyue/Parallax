<script setup lang="ts">
/**
 * 成品抽屉：最近生成的文件或文件夹（最多 10 条），点击打开，标题点击打开成品目录；
 * 行尾 hover 出复制路径与删除按钮（参考待办行的显隐交互，直接删除无确认）。
 * 数据自取：挂载时拉取一次，订阅 artifacts.onChanged 自动刷新（面板隐藏时随组件卸载退订）。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { ArtifactFile } from '@shared/types'
import {
  IconCopy as copyIcon,
  IconFileCode as artifactCodeIcon,
  IconFileSpreadsheet as artifactSheetIcon,
  IconFileText as artifactDocumentIcon,
  IconFileTypePdf as artifactPdfIcon,
  IconPhoto as artifactImageIcon,
  IconFolder as artifactFolderIcon,
  IconFolderOpen as folderOpenIcon,
  IconRefresh as refreshIcon,
  IconTrash as trashIcon,
} from '@tabler/icons-vue'
import { showToast } from '@renderer/services/toast'

const artifacts = ref<ArtifactFile[]>([])
const cleanup: Array<() => void> = []

async function loadArtifacts(): Promise<void> {
  artifacts.value = await window.parallax?.artifacts.list().catch(() => []) ?? []
}

async function openArtifact(item: ArtifactFile): Promise<void> {
  await window.parallax?.artifacts.open(item.name)
}

/** 复制成品的完整路径，文件与文件夹共用。 */
async function copyArtifactPath(item: ArtifactFile): Promise<void> {
  try {
    await navigator.clipboard.writeText(item.path)
    showToast('路径已复制')
  } catch {
    showToast(`复制路径失败：${item.name}`, 'error', 4000)
  }
}

/** 删除成品（文件或文件夹均递归删除，不可恢复）；成功经 onChanged 自动刷新列表。 */
async function removeArtifact(item: ArtifactFile): Promise<void> {
  const ok = await window.parallax?.artifacts.delete(item.name).catch(() => false) ?? false
  if (!ok) showToast(`删除失败：${item.name}`, 'error', 4000)
}

async function openArtifactsDirectory(): Promise<void> {
  await window.parallax?.artifacts.openDirectory()
}

/** 按扩展名挑成品行的文件类型图标 */
function artifactIcon(item: ArtifactFile): typeof artifactDocumentIcon {
  if (item.kind === 'directory') return artifactFolderIcon
  const extension = item.name.split('.').pop()?.toLowerCase() ?? ''
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'html', 'css', 'scss', 'json', 'md', 'py', 'rs', 'go', 'java', 'c', 'h', 'cpp', 'sh', 'bat', 'ps1', 'sql', 'yaml', 'yml', 'toml'].includes(extension)) return artifactCodeIcon
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(extension)) return artifactImageIcon
  if (extension === 'pdf') return artifactPdfIcon
  if (['csv', 'xls', 'xlsx', 'ods'].includes(extension)) return artifactSheetIcon
  return artifactDocumentIcon
}

/** 今天只显示时分，其它显示月/日 */
function artifactTime(timestamp: number): string {
  const date = new Date(timestamp)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'})
  }
  return date.toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'})
}

onMounted(async () => {
  await loadArtifacts()
  const api = window.parallax
  if (!api) return
  cleanup.push(api.artifacts.onChanged(() => void loadArtifacts()))
})
onBeforeUnmount(() => cleanup.forEach((dispose) => dispose()))
</script>

<template>
  <section class="panel-surface demo-products">
    <header class="panel-page-heading">
      <h2 class="panel-page-title"><button type="button" @click="openArtifactsDirectory">成品</button></h2>
      <button class="artifact-heading-action" type="button" title="打开成品文件夹"
              aria-label="打开成品文件夹" @click="openArtifactsDirectory">
        <component :is="folderOpenIcon" :size="14" :stroke-width="1.8" aria-hidden="true"/>
      </button>
      <button class="artifact-heading-action" type="button" title="刷新成品列表" aria-label="刷新成品列表"
              @click="loadArtifacts">
        <component :is="refreshIcon" :size="14" :stroke-width="1.8" aria-hidden="true"/>
      </button>
    </header>
    <div v-for="item in artifacts.slice(0, 10)" :key="item.name" class="artifact-row">
      <button class="artifact-open" type="button" :title="item.name" @click="openArtifact(item)">
        <component :is="artifactIcon(item)" class="product-mark" :size="16" :stroke-width="1.7"
                   aria-hidden="true"/>
        <span>{{ item.name }}</span>
        <time>{{ artifactTime(item.updatedAt) }}</time>
      </button>
      <button class="artifact-action artifact-copy" type="button" title="复制路径" :aria-label="`复制 ${item.name} 的路径`"
              @click="copyArtifactPath(item)">
        <component :is="copyIcon" :size="14" :stroke-width="1.7" aria-hidden="true"/>
      </button>
      <button class="artifact-action artifact-remove" type="button" title="删除" :aria-label="`删除 ${item.name}`"
              @click="removeArtifact(item)">
        <component :is="trashIcon" :size="14" :stroke-width="1.7" aria-hidden="true"/>
      </button>
    </div>
    <p v-if="!artifacts.length" class="artifact-empty">生成的文件或文件夹会显示在这里</p>
  </section>
</template>

<style scoped src="../panel-common.css"></style>

<style scoped>
.demo-products { padding: 8px; }

.artifact-heading-action {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-control);
}

.artifact-empty {
  margin: 0;
  padding: 16px 0;
  font-size: var(--font-size-panel-body);
  line-height: 1.65;
}

/* 成品行：行容器承载 hover 背景，内含打开按钮与 hover 才显示的操作按钮（布局参考待办行）。 */
.artifact-row {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  gap: 2px;
  padding: 0 4px;
  border-bottom: 1px solid var(--agent-rule);
  border-radius: var(--radius-control);
}

.artifact-row:hover { background: var(--surface); }

/* 打开按钮：图标 + 文件名（弹性收缩）+ 时间右对齐 */
.artifact-open {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  gap: 8px;
  padding: 14px 0;
  color: var(--ink);
  text-align: left;
}

.artifact-open span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: var(--font-size-panel-body);
  line-height: 1.5;
}

.artifact-open time {
  flex: none;
  width: 42px;
  color: var(--agent-faint);
  font-size: var(--font-size-panel-meta);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.product-mark {
  flex: none;
  color: var(--agent-quiet);
}

/* 操作按钮默认隐藏，悬停行内或键盘聚焦时才显示（占位不变，避免行内布局跳动） */
.artifact-action {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  min-height: 28px;
  border-radius: var(--radius-control);
  color: var(--agent-faint);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-standard);
}

.artifact-row:hover .artifact-action,
.artifact-row:focus-within .artifact-action { opacity: 1; }

.artifact-copy:hover { background: var(--surface); color: var(--ink); }
.artifact-remove:hover { background: var(--danger-soft); color: var(--danger); }
</style>
