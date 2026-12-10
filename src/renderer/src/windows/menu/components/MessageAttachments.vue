<script setup lang="ts">
/**
 * 用户消息气泡内的附件缩略图：Flutter `_UserAttachmentThumb` 的移植。
 * 历史会话只存 localPath，缩略图经主进程按需解码（320 宽 data URL）并缓存；
 * 图片点击先全屏打开弹窗，再经主进程读原图替换缩略图；非图片用系统默认程序打开。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ChatAttachmentMeta } from '@shared/chat'
import { IconFileText } from '@tabler/icons-vue'
import ImageViewer from '../../../components/ImageViewer.vue'

const props = withDefaults(defineProps<{
  items: ChatAttachmentMeta[]
  /** 附件归属的实体会话 key，主进程按实体解析相对路径 */
  entityKey?: string
}>(), { entityKey: 'agent' })

/** localPath → data URL（null = 已重试仍失败，显示占位符） */
const thumbs = ref<Record<string, string | null>>({})
/** 正在请求的路径：监听与重试可能并发触发，避免重复请求 */
const loading = new Set<string>()
/** 读取失败的重试次数：发送时主进程会二次落盘同一文件，瞬间可能读到空文件 */
const retries = new Map<string, number>()
const MAX_THUMB_RETRIES = 2
const retryTimers = new Set<ReturnType<typeof setTimeout>>()
const viewer = ref<{ src: string | null; fileName: string; loading: boolean } | null>(null)
/** 预览请求序号：快速连点不同图片时，丢弃先返回的旧结果。 */
let viewerRequest = 0

function isImage(item: ChatAttachmentMeta): boolean {
  return item.mimeType.startsWith('image/')
}

async function loadThumbs(): Promise<void> {
  for (const item of props.items) {
    if (!isImage(item) || item.localPath in thumbs.value || loading.has(item.localPath)) continue
    loading.add(item.localPath)
    let url: string | null = null
    try {
      url = await window.parallax.attachments.thumbnail(props.entityKey, item.localPath)
    } catch {
      // 读取失败按未命中处理
    } finally {
      loading.delete(item.localPath)
    }
    if (url) {
      thumbs.value[item.localPath] = url
      retries.delete(item.localPath)
      continue
    }
    // 失败不立刻缓存：文件可能正在被主进程重写，稍后有限次重试
    const count = retries.get(item.localPath) ?? 0
    if (count >= MAX_THUMB_RETRIES) {
      thumbs.value[item.localPath] = null
      continue
    }
    retries.set(item.localPath, count + 1)
    const timer = setTimeout(() => {
      retryTimers.delete(timer)
      void loadThumbs()
    }, 300 * (count + 1))
    retryTimers.add(timer)
  }
}

onMounted(loadThumbs)
watch(() => props.items, loadThumbs)
onBeforeUnmount(() => {
  for (const timer of retryTimers) clearTimeout(timer)
  retryTimers.clear()
})

async function open(item: ChatAttachmentMeta): Promise<void> {
  if (!isImage(item)) {
    void window.parallax.attachments.openFile(props.entityKey, item.localPath)
    return
  }
  const request = ++viewerRequest
  // 先用已有的缩略图立即铺满弹窗，原图读取完成后再替换，避免黑屏等待。
  viewer.value = { src: thumbs.value[item.localPath] ?? null, fileName: item.fileName, loading: true }
  try {
    const content = await window.parallax.attachments.readContent(props.entityKey, item.localPath)
    if (request !== viewerRequest || !viewer.value) return
    if (content) viewer.value.src = `data:${item.mimeType};base64,${content.dataBase64}`
  } catch {
    // 原图读取失败时保留缩略图兜底。
  } finally {
    if (request === viewerRequest && viewer.value) viewer.value.loading = false
  }
}
</script>

<template>
  <div class="message-attachments">
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="thumb"
      :class="{ image: isImage(item) }"
      :title="item.fileName"
      @click="open(item)"
    >
      <img
        v-if="isImage(item) && thumbs[item.localPath]"
        class="preview"
        :src="thumbs[item.localPath] ?? ''"
        alt=""
      />
      <span v-else-if="isImage(item)" class="broken">!</span>
      <span v-else class="file">
        <IconFileText :size="22" :stroke-width="1.8" aria-hidden="true" />
        <b>{{ item.fileName }}</b>
      </span>
    </button>
    <ImageViewer
      v-if="viewer"
      :src="viewer.src"
      :file-name="viewer.fileName"
      :loading="viewer.loading"
      @close="viewer = null"
    />
  </div>
</template>

<style scoped>
.message-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.thumb {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--sunken);
}
.preview {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.broken {
  color: var(--ink3);
  font-size: 16px;
}
.file {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 6px;
}
.file svg {
  width: 18px;
  height: 18px;
  opacity: 0.72;
}
.file b {
  display: -webkit-box;
  overflow: hidden;
  margin-top: 4px;
  color: var(--ink3);
  font-size: 10px;
  font-weight: 400;
  text-align: center;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-all;
}
</style>
