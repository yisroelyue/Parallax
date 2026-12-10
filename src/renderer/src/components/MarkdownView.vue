<script setup lang="ts">
import { computed, createVNode, nextTick, onMounted, ref, render as renderVue, watch } from 'vue'
import { renderMarkdown } from '../services/markdown'
import { writeRendererLog } from '../services/renderer-log'
import { IconCheck, IconCopy, IconDownload, IconEye, IconX } from '@tabler/icons-vue'
import ImageViewer from './ImageViewer.vue'
import 'katex/dist/katex.min.css'
import '../styles/markdown.css'

/** mermaid 的 default 导出是单例实例而非类，取类型要经 typeof import() */
type MermaidApi = typeof import('mermaid').default

/**
 * Markdown 展示组件：v-html 渲染（html:false，正文已转义），
 * 链接与复制按钮由这里统一代理——渲染进程不直接导航外部地址。
 * mermaid 块（.md-mermaid）在流式结束后渲染为 SVG；失败/未加载时保留源码降级视图。
 */

const props = defineProps<{ text: string; streaming?: boolean }>()

const html = computed(() => renderMarkdown(props.text ?? ''))
const root = ref<HTMLElement | null>(null)
const previewSvg = ref('')
const previewVisible = ref(false)
/** 正文图片的全屏预览（点击 .md-body 内的 img 打开） */
const imagePreview = ref<{ src: string; fileName: string } | null>(null)

/** mermaid 模块懒加载缓存；未安装依赖/加载失败时为 null（永久降级源码视图）。 */
let mermaidModule: MermaidApi | null = null
let mermaidLoading: Promise<MermaidApi | null> | null = null
let mermaidSequence = 0
let mermaidRenderQueue: Promise<void> = Promise.resolve()
let renderScheduled = false
async function loadMermaid(): Promise<MermaidApi | null> {
  if (mermaidModule) return mermaidModule
  if (!mermaidLoading) {
    mermaidLoading = import('mermaid')
      .then((module) => (mermaidModule = module.default))
      .catch(() => null)
  }
  return mermaidLoading
}

/** 渲染容器内的 mermaid 块：同主题已渲染的跳过，语法错误加提示并保留源码。 */
async function renderMermaidBlocks(): Promise<void> {
  const mermaid = await loadMermaid()
  const host = root.value
  if (!mermaid || !host) return
  const blocks = Array.from(host.querySelectorAll<HTMLElement>('.md-mermaid'))
  const render = async () => {
    // Mermaid 使用共享的全局配置和解析状态，跨消息也必须串行渲染。
    for (const block of blocks) {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default'
      if (!block.isConnected || block.dataset.rendered === theme) continue
      const source = block.dataset.source ?? ''
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme,
          securityLevel: 'strict',
          // 使用 SVG 原生文本标签，避免 foreignObject 污染 Canvas，导致 PNG 导出被浏览器拦截。
          htmlLabels: false,
        })
        const id = `md-mermaid-${(mermaidSequence += 1)}`
        // 将临时渲染节点限定在当前图表容器，避免 Mermaid 在 body 中按 ID 清理时串到其他消息。
        const { svg } = await mermaid.render(id, source, block)
        // 会话切换或 Markdown 更新后，丢弃已过期的异步结果。
        if (!block.isConnected || block.dataset.source !== source) continue
        for (const iconButton of block.querySelectorAll('.md-mermaid-preview, .md-mermaid-download, .md-mermaid-copy')) {
          renderVue(null, iconButton)
        }
        block.innerHTML = `<div class="md-mermaid-toolbar"></div><div class="md-mermaid-svg">${svg}</div>`
        const toolbar = block.querySelector<HTMLElement>('.md-mermaid-toolbar')
        if (toolbar) {
          const label = document.createElement('span')
          label.className = 'md-mermaid-label'
          label.textContent = 'Mermaid'
          const actions = document.createElement('div')
          actions.className = 'md-mermaid-actions'
          const preview = document.createElement('button')
          preview.type = 'button'
          preview.className = 'md-mermaid-preview'
          preview.setAttribute('aria-label', '预览图表')
          renderVue(createVNode(IconEye, { size: 18, strokeWidth: 1.8, 'aria-hidden': true }), preview)
          actions.append(preview)
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'md-mermaid-download'
          button.setAttribute('aria-label', '下载 PNG')
          renderVue(createVNode(IconDownload, { size: 18, strokeWidth: 1.8, 'aria-hidden': true }), button)
          actions.append(button)
          const copy = document.createElement('button')
          copy.type = 'button'
          copy.className = 'md-mermaid-copy'
          copy.setAttribute('aria-label', '复制 Mermaid 代码')
          renderVue(createVNode(IconCopy, { size: 18, strokeWidth: 1.8, 'aria-hidden': true }), copy)
          actions.append(copy)
          toolbar.replaceChildren(label, actions)
        }
        block.dataset.rendered = theme
      } catch (error) {
        if (!block.isConnected || block.dataset.source !== source) continue
        block.dataset.rendered = 'error'
        const message = error instanceof Error ? error.message : String(error)
        const tip = document.createElement('p')
        tip.className = 'md-mermaid-error'
        tip.textContent = `无法渲染此 Mermaid 图表：${message.split('\n')[0]}（源码如下）`
        const pre = document.createElement('pre')
        pre.className = 'md-mermaid-src'
        const code = document.createElement('code')
        code.textContent = source
        pre.append(code)
        block.replaceChildren(tip, pre)
      }
    }
  }
  const queued = mermaidRenderQueue.then(render, render)
  mermaidRenderQueue = queued.then(() => undefined, () => undefined)
  await queued
}

/** 流式中不渲染（代码块多半不完整，白跑且必失败）；变化合并到下一帧。 */
function scheduleMermaid(): void {
  if (props.streaming || renderScheduled) return
  renderScheduled = true
  void nextTick(async () => {
    renderScheduled = false
    await renderMermaidBlocks()
  })
}

onMounted(scheduleMermaid)
watch([html, () => props.streaming], scheduleMermaid)

function handleClick(event: MouseEvent): void {
  const target = event.target as HTMLElement
  const preview = target.closest<HTMLButtonElement>('.md-mermaid-preview')
  if (preview) {
    const block = preview.closest<HTMLElement>('.md-mermaid')
    const svg = block?.querySelector<SVGSVGElement>('.md-mermaid-svg > svg')
    if (svg) {
      previewSvg.value = cloneSvgWithUniqueIds(svg)
      previewVisible.value = true
    }
    return
  }
  const download = target.closest<HTMLButtonElement>('.md-mermaid-download')
  if (download) {
    const svg = download.closest('.md-mermaid')?.querySelector<SVGSVGElement>('.md-mermaid-svg > svg')
    if (svg) {
      writeRendererLog({ level: 'INFO', scope: 'mermaid-png', message: '开始导出', details: {
        viewBox: svg.getAttribute('viewBox'),
        width: svg.getAttribute('width'),
        height: svg.getAttribute('height'),
        foreignObjectCount: svg.querySelectorAll('foreignObject').length,
        imageCount: svg.querySelectorAll('image').length,
        svgLength: svg.outerHTML.length,
      } })
      download.title = '正在生成 PNG…'
      void downloadSvgPng(svg).then((format) => {
        if (download.isConnected) {
          download.title = format === 'png' ? 'PNG 已开始下载' : 'PNG 转换失败，已改为下载 SVG'
          download.setAttribute('aria-label', format === 'png' ? 'PNG 已开始下载' : '已改为下载 SVG')
        }
      }).catch((error: unknown) => {
        console.error('Mermaid PNG 导出失败', error)
        if (download.isConnected) {
          download.title = '导出失败，请重试'
          download.setAttribute('aria-label', '导出失败，请重试')
        }
      })
    }
    return
  }
  const mermaidCopy = target.closest<HTMLButtonElement>('.md-mermaid-copy')
  if (mermaidCopy) {
    const source = mermaidCopy.closest<HTMLElement>('.md-mermaid')?.dataset.source
    if (source !== undefined) {
      void navigator.clipboard?.writeText(source).then(() => {
        if (!mermaidCopy.isConnected) return
        renderVue(createVNode(IconCheck, { size: 18, strokeWidth: 1.8, 'aria-hidden': true }), mermaidCopy)
        window.setTimeout(() => {
          if (!mermaidCopy.isConnected) return
          renderVue(createVNode(IconCopy, { size: 18, strokeWidth: 1.8, 'aria-hidden': true }), mermaidCopy)
        }, 1200)
      })
    }
    return
  }
  const image = target.closest<HTMLImageElement>('.md-body img')
  if (image) {
    // 图片统一用全屏弹窗查看；data URL 与远程地址都直接交给查看器。
    event.preventDefault()
    const src = image.currentSrc || image.src
    if (!src) return
    imagePreview.value = { src, fileName: image.alt.trim() || '图片' }
    return
  }
  const link = target.closest('a.md-link') as HTMLAnchorElement | null
  if (link) {
    event.preventDefault()
    const href = link.getAttribute('href') ?? ''
    if (/^https?:\/\//i.test(href)) window.parallax?.openExternal(href)
    return
  }
  const copy = target.closest<HTMLButtonElement>('.md-copy')
  if (copy) {
    const code = copy.dataset.code ?? ''
    void navigator.clipboard?.writeText(code).then(() => {
      copy.textContent = '已复制'
      setTimeout(() => {
        if (!copy.isConnected) return
        copy.textContent = '复制'
      }, 1200)
    })
  }
}

function closePreview(): void {
  previewVisible.value = false
  previewSvg.value = ''
}

function cloneSvgWithUniqueIds(source: SVGSVGElement): string {
  const clone = source.cloneNode(true) as SVGSVGElement
  const prefix = `md-preview-${(mermaidSequence += 1)}-`
  const idMap = new Map<string, string>()
  for (const element of [clone, ...Array.from(clone.querySelectorAll<SVGElement>('[id]'))]) {
    const id = element.getAttribute('id')
    if (!id) continue
    const uniqueId = `${prefix}${id}`
    idMap.set(id, uniqueId)
    element.setAttribute('id', uniqueId)
  }
  const elements = [clone, ...Array.from(clone.querySelectorAll<SVGElement>('*'))]
  const mappings = [...idMap].sort(([left], [right]) => right.length - left.length)
  for (const element of elements) {
    for (const attribute of Array.from(element.attributes)) {
      let value = attribute.value
      for (const [id, uniqueId] of mappings) {
        value = value.replaceAll(`#${id}`, `#${uniqueId}`)
        if (attribute.name === 'aria-labelledby' || attribute.name === 'aria-describedby') {
          value = value.replace(new RegExp(`(^|\\s)${id}(?=\\s|$)`, 'g'), `$1${uniqueId}`)
        }
      }
      if (value !== attribute.value) element.setAttribute(attribute.name, value)
    }
    if (element.tagName.toLowerCase() === 'style') {
      for (const [id, uniqueId] of mappings) {
        element.textContent = element.textContent?.replaceAll(`#${id}`, `#${uniqueId}`) ?? ''
      }
    }
  }
  return clone.outerHTML
}

async function downloadSvgPng(svgElement: SVGSVGElement): Promise<'png' | 'svg'> {
  let stage = '准备 SVG'
  const svg = svgElement.cloneNode(true) as SVGSVGElement
  const viewBox = svg.viewBox.baseVal
  const width = Math.ceil(viewBox.width || Number(svg.getAttribute('width')) || 1200)
  const height = Math.ceil(viewBox.height || Number(svg.getAttribute('height')) || 800)
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], {
    type: 'image/svg+xml;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  try {
    stage = '解码 SVG 图片'
    const image = new Image()
    image.src = url
    await image.decode()
    writeRendererLog({ level: 'INFO', scope: 'mermaid-png', message: 'SVG 图片解码成功', details: { naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight } })
    const scale = Math.min(2, 4096 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    stage = '创建 Canvas 上下文'
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建 Canvas 上下文')
    stage = '绘制到 Canvas'
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    stage = '编码 PNG'
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('PNG 编码失败')
    const downloadUrl = URL.createObjectURL(png)
    const anchor = document.createElement('a')
    anchor.href = downloadUrl
    anchor.download = `mermaid-${new Date().toISOString().replace(/[:.]/g, '-')}.png`
    anchor.style.display = 'none'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    // Chromium 需要在 click 事件处理完成后才能读取 blob URL，立即 revoke 会导致下载无响应。
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
    writeRendererLog({ level: 'INFO', scope: 'mermaid-png', message: 'PNG 导出成功', details: { width: canvas.width, height: canvas.height, bytes: png.size } })
    return 'png'
  } catch (error) {
    writeRendererLog({ level: 'ERROR', scope: 'mermaid-png', message: 'PNG 导出阶段失败，改为下载 SVG', details: {
      stage,
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error),
      width,
      height,
      svgLength: svg.outerHTML.length,
      foreignObjectCount: svg.querySelectorAll('foreignObject').length,
      imageCount: svg.querySelectorAll('image').length,
    } })
    // 某些 Mermaid SVG 含 foreignObject，Chromium 无法将其解码进 Canvas；保底直接下载原始 SVG。
    const fallback = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' })
    triggerBlobDownload(fallback, `mermaid-${new Date().toISOString().replace(/[:.]/g, '-')}.svg`)
    return 'svg'
  } finally {
    URL.revokeObjectURL(url)
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const downloadUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = downloadUrl
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
}
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html —— html:false 已转义正文 -->
  <div class="markdown-view">
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div ref="root" class="md-body" :class="{ streaming }" @click="handleClick" v-html="html" />
    <div v-if="previewVisible" class="md-mermaid-preview-window" @click.self="closePreview" @keydown.esc="closePreview">
      <section class="md-mermaid-preview-dialog" role="dialog" aria-modal="true" aria-label="Mermaid 图表预览">
        <header class="md-mermaid-preview-header">
          <span>图表预览</span>
          <div class="md-mermaid-preview-actions">
            <button class="md-mermaid-preview-close" type="button" aria-label="关闭预览" @click="closePreview">
              <IconX :size="18" :stroke-width="1.8" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div class="md-mermaid-preview-content" v-html="previewSvg" />
      </section>
    </div>
    <ImageViewer
      v-if="imagePreview"
      :src="imagePreview.src"
      :file-name="imagePreview.fileName"
      @close="imagePreview = null"
    />
  </div>
</template>

<style>
.md-body .md-mermaid { position: relative; height: 400px; }
.md-body .md-mermaid-toolbar {
  position: absolute;
  z-index: 1;
  top: 0;
  right: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--line-soft);
  box-sizing: border-box;
}
.md-body .md-mermaid-label { color: var(--ink3); font-size: 12px; font-weight: 600; }
.md-body .md-mermaid-actions { display: flex; flex: none; align-items: center; gap: 2px; }
.md-body .md-mermaid-preview,
.md-body .md-mermaid-download,
.md-body .md-mermaid-copy {
  display: flex;
  flex: 0 0 30px;
  align-items: center;
  justify-content: center;
  width: 30px;
  min-width: 30px;
  height: 30px;
  min-height: 30px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  line-height: 0;
  cursor: pointer;
}
.md-body .md-mermaid-actions button svg { display: block; flex: none; width: 18px; height: 18px; }
.md-body .md-mermaid-preview:hover,
.md-body .md-mermaid-download:hover,
.md-body .md-mermaid-copy:hover { background: var(--hover); color: var(--ink); }
.md-body .md-mermaid-svg { width: 100%; height: 100%; box-sizing: border-box; padding: 48px 10px 10px; overflow: hidden; }
.md-body .md-mermaid-svg svg { display: block; width: 100%; height: 100%; max-width: none; }
.md-mermaid-preview-window {
  position: fixed;
  z-index: 10000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 3vh 3vw;
  background: rgb(0 0 0 / 0.72);
}
.md-mermaid-preview-dialog {
  display: flex;
  flex-direction: column;
  width: min(94vw, 1400px);
  height: min(92vh, 1000px);
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--surface);
  box-shadow: var(--shadow-window);
}
.md-mermaid-preview-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  color: var(--heading);
}
.md-mermaid-preview-actions { display: flex; gap: 8px; }
.md-mermaid-preview-close { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); cursor: pointer; }
.md-mermaid-preview-close:hover { background: var(--hover); color: var(--ink); }
.md-mermaid-preview-content { display: grid; flex: 1; min-height: 0; place-items: center; padding: 20px; overflow: auto; }
.md-mermaid-preview-content svg { width: 100%; height: 100%; max-width: 100%; max-height: 100%; }
</style>
