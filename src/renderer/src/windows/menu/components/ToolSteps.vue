<script setup lang="ts">
/**
 * 工具步骤：对话中保留工具概览，点击后在弹窗内查看调用与结果详情。
 * 原生模态弹窗负责焦点约束与关闭后的焦点恢复，打开状态不落盘。
 * diff 面板挂在产生它的工具行下（FileChanges），留痕卡挂在 ask 行下。
 */
import { computed, nextTick, onBeforeUnmount, onDeactivated, ref } from 'vue'
import type { Component } from 'vue'
import { IconChevronRight, IconX } from '@tabler/icons-vue'
import type { ToolEvent } from '@shared/chat'
import { toolDisplayParameters, toolIconSrc, toolNodeColor, toolRowTitle, toolSummary } from '../tool-display'
import FileChanges from './FileChanges.vue'
import QuestionRecordCard from './QuestionRecordCard.vue'

const props = withDefaults(defineProps<{
  events: ToolEvent[]
  /** 当前实体会话 key：grep 结果里的文件按实体解析后打开 */
  entityKey?: string
}>(), { entityKey: 'agent' })

const dialog = ref<HTMLDialogElement | null>(null)
const detailsOpen = ref(false)
const single = computed(() => props.events.length === 1 ? props.events[0] : null)

async function openDetails(): Promise<void> {
  detailsOpen.value = true
  await nextTick()
  if (!detailsOpen.value || !dialog.value) return
  const onlyCall = single.value && dialog.value.querySelector<HTMLDetailsElement>('.tool-call')
  if (onlyCall) onlyCall.open = true
  dialog.value.showModal()
  window.addEventListener('keydown', onKeydown, true)
}

function closeDetails(): void {
  window.removeEventListener('keydown', onKeydown, true)
  dialog.value?.close()
  detailsOpen.value = false
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  // 避免关闭详情时同时触发对话输入框或提问卡的取消操作。
  event.preventDefault()
  event.stopPropagation()
  closeDetails()
}

function onBackdropClick(event: MouseEvent): void {
  if (!dialog.value || event.target !== dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDetails()
}

onDeactivated(closeDetails)
onBeforeUnmount(closeDetails)

const anyRunning = computed(() => props.events.some((event) => event.running))
const latestProgress = computed(() => {
  const event = [...props.events].reverse().find(item => item.running && item.progress)
  return event?.progress?.split('\n\n').at(-1)?.split('\n')[0] ?? ''
})
/** 按工具原名汇总次数，保留首次调用顺序，避免同名文案混淆不同工具。 */
const toolGroups = computed(() => {
  const groups = new Map<string, { name: string; title: string; count: number }>()
  for (const event of props.events) {
    const existing = groups.get(event.name)
    if (existing) existing.count++
    else groups.set(event.name, { name: event.name, title: toolRowTitle(event), count: 1 })
  }
  return [...groups.values()]
})

/** 工具行图标统一从显示映射获取。 */
function iconFor(event: ToolEvent): Component | null {
  return toolIconSrc(event.name)
}

function grepEntries(event: ToolEvent): Array<{ path: string; line?: number; text?: string; count?: number }> {
  if (event.name !== 'grep' || !event.result || typeof event.result !== 'object') return []
  const entries = (event.result as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return []
  return entries.filter((item): item is { path: string; line?: number; text?: string; count?: number } =>
    Boolean(item && typeof item === 'object' && typeof item.path === 'string')).slice(0, 20)
}

function openGrepFile(path: string): void {
  void window.parallax.attachments.openFile(props.entityKey, path)
}

function grepTotal(event: ToolEvent): number {
  if (!event.result || typeof event.result !== 'object') return 0
  const total = (event.result as { total?: unknown }).total
  return typeof total === 'number' ? total : 0
}

function resultText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)
}

/** 从详情底部收起当前调用，并将键盘焦点和滚动位置带回工具行。 */
function collapseTool(event: MouseEvent): void {
  const button = event.currentTarget
  if (!(button instanceof HTMLElement)) return
  const details = button.closest<HTMLDetailsElement>('.tool-call')
  if (!details) return
  details.open = false
  const summary = details.querySelector<HTMLElement>(':scope > summary')
  summary?.focus({ preventScroll: true })
  summary?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}

</script>

<template>
  <div v-if="events.length" class="tool-steps" :class="{ 'single-tool': single }">
    <button v-if="single" type="button" class="group-head single-head" aria-haspopup="dialog"
            :title="'查看' + toolRowTitle(single) + '详情'" @click="openDetails">
      <component :is="iconFor(single)" class="icon" :size="14" :stroke-width="1.8" aria-hidden="true" />
      <span class="single-name">{{ toolRowTitle(single) }}</span>
      <i v-if="single.running" class="status" aria-label="执行中" />
      <span v-else-if="single.error" class="not-succeeded">未成功</span>
    </button>
    <button v-else type="button" class="group-head" aria-haspopup="dialog" aria-label="查看工具结果详情" @click="openDetails">
      <span class="head-content">
        <span class="count"><i v-if="anyRunning" class="status" aria-hidden="true" />调用{{ events.length }}项工具</span>
        <span class="tool-tags">
          <span v-for="tool in toolGroups" :key="tool.name" class="tool-tag" :title="`${tool.title}：调用${tool.count}次`">
            <component :is="toolIconSrc(tool.name)" class="tag-icon" :size="14" :stroke-width="1.8" aria-hidden="true" />
            <span class="tag-name">{{ tool.title }}</span>
            <span class="tag-count">{{ tool.count }}</span>
          </span>
        </span>
      </span>
      <IconChevronRight class="chevron" :size="14" :stroke-width="2.4" aria-hidden="true" />
    </button>
    <p v-if="latestProgress" class="output-empty progress-preview" :title="latestProgress">{{ latestProgress }}</p>
    <Teleport to="body">
      <dialog ref="dialog" class="tool-dialog" aria-label="工具结果详情" @cancel.prevent="closeDetails" @close="closeDetails" @click="onBackdropClick">
        <template v-if="detailsOpen">
          <header class="dialog-head">
            <div><h2>工具结果详情</h2><span class="dialog-count">共 {{ events.length }} 次调用<template v-if="anyRunning"> · 执行中</template></span></div>
            <button type="button" class="dialog-close" aria-label="关闭工具详情" autofocus @click="closeDetails"><IconX :size="18" aria-hidden="true" /></button>
          </header>
          <div class="group-body">
            <div v-for="event in events" :key="event.id" class="tool-item" :class="{ running: event.running }" :style="{ '--tool-node-color': toolNodeColor(event.name) }">
              <details class="tool-call">
              <summary class="tool-row">
                <component :is="iconFor(event)" v-if="iconFor(event)" class="icon" :size="14" :stroke-width="1.8" aria-hidden="true" />
                <span class="title">
                  {{ toolRowTitle(event) }}<template v-if="toolSummary(event)">：{{ toolSummary(event) }}</template>
                </span>
                <span v-if="event.error && !event.running" class="not-succeeded">未成功</span>
                <IconChevronRight class="row-chevron" :size="14" aria-hidden="true" />
              </summary>
              <p v-if="event.error && event.errorMessage" class="error" :class="{ muted: event.errorMessage.includes('提问已搁置') }">
                {{ event.errorMessage.includes('提问已搁置') ? '提问已搁置' : `错误: ${event.errorMessage}` }}
              </p>
              <div v-if="toolDisplayParameters(event) !== undefined" class="tool-output">
                <p class="output-label">调用参数</p>
                <pre>{{ resultText(toolDisplayParameters(event)) }}</pre>
              </div>
              <div v-if="event.progress" class="tool-output">
                <p class="output-label">执行过程<template v-if="event.running"> · 实时更新</template></p>
                <pre>{{ event.progress }}</pre>
              </div>
              <div v-if="event.result !== undefined" class="tool-output">
                <p class="output-label">工具输出</p>
                <pre>{{ resultText(event.result) }}</pre>
              </div>
              <p v-else class="output-empty">{{ event.running ? '正在执行，等待工具返回结果…' : '暂无工具输出' }}</p>
              <details v-if="event.changes?.length" class="tool-output">
                <summary>查看差异</summary>
                <FileChanges class="changes" :changes="event.changes" />
              </details>
              <div v-if="grepEntries(event).length" class="grep-results">
                <div v-for="(entry, index) in grepEntries(event)" :key="`${entry.path}:${entry.line ?? index}`" class="grep-result">
                  <button type="button" class="grep-link" :title="entry.path" @click="openGrepFile(entry.path)">{{ entry.path }}<template v-if="entry.line">:{{ entry.line }}</template></button>
                  <span v-if="entry.count !== undefined">（{{ entry.count }}）</span>
                  <span v-if="entry.text" class="grep-text">{{ entry.text }}</span>
                </div>
                <span v-if="grepTotal(event) > 20" class="grep-more">仅显示前 20 条</span>
              </div>
              <QuestionRecordCard v-if="event.questionPanels?.length" :panel="event.questionPanels[event.questionPanels.length - 1]" />
              <div class="tool-footer">
                <button type="button" class="collapse-tool" @click="collapseTool">
                  <IconChevronRight class="collapse-icon" :size="14" :stroke-width="1.8" aria-hidden="true" />
                  <span>收起</span>
                </button>
              </div>
              </details>
            </div>
          </div>
        </template>
      </dialog>
    </Teleport>
  </div>
</template>

<style scoped>
/* 浅灰底区分工具过程与正文，左侧竖线贯穿概览与步骤，节点对齐竖线。 */
.tool-steps { margin: 8px 0 16px 2px; min-width: 0; padding: 4px 12px 4px 14px; border-left: 1px solid var(--line); background: var(--sunken); }
/* 头是元信息，字号与字重低于正文。 */
.group-head { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 9px 0; border: 0; background: transparent; color: var(--ink2); font-size: 13px; font-weight: 500; text-align: left; cursor: pointer; }
.group-head:hover { color: var(--ink); }
.tool-steps.single-tool { margin: 4px 0; padding: 0; border: 0; background: transparent; }
.group-head.single-head { align-items: center; width: fit-content; max-width: 100%; gap: 6px; padding: 2px 0; }
.single-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.single-head:hover .single-name { text-decoration: underline; }
.group-head:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: var(--radius-control); }
.head-content { display: flex; flex: 1; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-width: 0; }
/* 矢量箭头：替代原来的 CSS 三角（border hack 边缘发毛、旋转也只有一个死三角） */
.chevron { flex: none; margin: 5px 0 0 auto; color: var(--ink3); transition: transform var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard); }
.group-head:hover .chevron { color: var(--ink); }
/* 状态灯只在执行中显示：完成/失败时不占位，避免头里多一个无意义圆点 */
.status { flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); animation: status-breathe 1.3s ease-in-out infinite; }
@keyframes status-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
/* 总数与工具标签共用换行流，总数始终对齐首行，续行从左侧开始。 */
.count { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 4px 0; color: var(--body); letter-spacing: 0.08em; white-space: nowrap; font-variant-numeric: tabular-nums; }
.tool-tags { display: contents; }
.tool-tag { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 4px 7px; border-radius: var(--radius-tag); background: var(--raised); color: var(--ink2); font-size: 12px; font-weight: 400; }
.tag-icon { flex: none; }
.tag-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.tag-count { flex: none; color: var(--ink3); font-variant-numeric: tabular-nums; }
/* 未成功只用中性色标注，不标红。 */
.not-succeeded { flex: none; color: var(--ink3); font-size: 12px; font-weight: 400; }
/* 弹窗固定页头，调用列表独立滚动，长输出自动换行。 */
.tool-dialog { box-sizing: border-box; width: min(max(820px, 50vw), calc(100vw - 48px)); height: 80vh; max-width: none; max-height: calc(100vh - 48px); padding: 0; overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--surface); color: var(--ink); box-shadow: var(--shadow-pop); font-family: var(--font-ui); }
.tool-dialog[open] { display: flex; flex-direction: column; }
.tool-dialog::backdrop { background: var(--dialog-overlay); }
.dialog-head { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--line-soft); }
.dialog-head h2 { margin: 0 0 5px; font-size: 14px; font-weight: 600; }
.dialog-count { color: var(--ink3); font-size: 12px; }
.dialog-close { display: grid; place-items: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); cursor: pointer; }
.dialog-close:hover { background: var(--sunken); color: var(--ink); }
.dialog-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.group-body { flex: 1; padding: 20px 20px 20px 34px; min-width: 0; min-height: 0; overflow: auto; scrollbar-gutter: stable; overscroll-behavior: contain; font-size: 12px; }
.output-label { margin: 0; }
.output-empty { margin: 8px 0 0 8px; color: var(--ink3); }
.progress-preview { margin: 0 0 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.tool-item { position: relative; min-width: 0; }
.tool-item + .tool-item { margin-top: 15px; }
.tool-item::before { content: ''; position: absolute; z-index: 1; box-sizing: border-box; left: -18px; top: 4px; width: 9px; height: 9px; border: 2px solid var(--surface); border-radius: 50%; background: var(--tool-node-color); }
/* 连接线由外层节点承载，内部详情收起时仍连接到下一个节点。 */
.tool-item:not(:last-child)::after { content: ''; position: absolute; left: -14px; top: 8px; width: 1px; height: calc(100% + 15px); background: var(--line); pointer-events: none; }
.tool-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
.tool-row { cursor: pointer; list-style: none; }
.tool-row::-webkit-details-marker { display: none; }
.tool-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: var(--radius-control); }
.row-chevron { flex: none; color: var(--ink3); }
.tool-call[open] > .tool-row .row-chevron { transform: rotate(90deg); }
.tool-footer { display: flex; justify-content: center; padding: 14px 0 4px; }
.collapse-tool { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 30px; padding: 5px 14px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); font-family: var(--font-ui); font-size: 12px; line-height: 20px; cursor: pointer; transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard); }
.collapse-icon { flex: none; transform: rotate(-90deg); }
.collapse-tool:hover { background: var(--sunken); color: var(--ink); }
.collapse-tool:active { background: var(--raised); }
.collapse-tool:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* diff 面板：宽度受限于容器（内部自行横向滚动），底部留白收紧，避免展开区尾部空当过大 */
.changes { margin: 8px 0 4px; min-width: 0; }
/* 运行时只改变节点透明度，保留工具自身的颜色。 */
.tool-item.running::before { animation: rail-breathe 1.3s ease-in-out infinite; }
@keyframes rail-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
@media (prefers-reduced-motion: reduce) {
  .tool-item.running::before { animation: none; }
  .status { animation: none; }
}
.icon { flex: none; width: 14px; height: 14px; opacity: 0.72; }
.title { flex: 1; min-width: 0; overflow: hidden; color: var(--body); white-space: nowrap; text-overflow: ellipsis; }
.tool-call[open] > .tool-row { align-items: flex-start; }
.tool-call[open] > .tool-row .title { white-space: pre-wrap; overflow-wrap: anywhere; }
.error { margin: 2px 0 2px 8px; color: var(--ink2); font-size: 12px; }
.error.muted { color: var(--ink3); }
.tool-output { min-width: 0; margin: 5px 0 5px 8px; color: var(--ink2); }
.tool-output > summary { cursor: pointer; }
.tool-output pre { margin: 5px 0 0; padding: 10px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--raised); color: var(--body); font-family: var(--font-code); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.grep-results { margin: 4px 0 6px 8px; color: var(--ink2); }
.grep-result { display: flex; gap: 4px; min-width: 0; padding: 2px 0; }
.grep-link { overflow: hidden; flex: none; max-width: 55%; color: var(--ink2); text-overflow: ellipsis; white-space: nowrap; text-decoration: underline; text-underline-offset: 2px; }
.grep-link:hover { color: var(--ink); }
.grep-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grep-more { color: var(--ink3); }
</style>
