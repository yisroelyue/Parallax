<script setup lang="ts">
/**
 * 全屏图片查看器：对话区 Markdown 图片与附件缩略图共用。
 * 黑底遮罩铺满窗口，图片 contain 居中；点击遮罩、关闭按钮或 Esc 关闭。
 */
import { onBeforeUnmount, onMounted } from 'vue'
import { IconX } from '@tabler/icons-vue'

defineProps<{
  /** 图片地址；加载中/失效时为空 */
  src: string | null
  fileName: string
  /** 正在读取原图（此时可能已有缩略图兜底） */
  loading?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  // 截图/捕获阶段拦截，避免同时触发输入框或提问卡的 Esc 逻辑。
  event.stopPropagation()
  event.preventDefault()
  emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <!-- 传送到 body：消息气泡带 `animation-fill-mode: both` 的 transform，
       会成为 fixed 定位的包含块，不传送的话弹窗只能盖住单条消息。 -->
  <Teleport to="body">
    <div
      class="viewer"
      role="dialog"
      aria-modal="true"
      :aria-label="`图片预览：${fileName}`"
      @click.self="emit('close')"
    >
      <button type="button" class="viewer-close" aria-label="关闭预览" @click="emit('close')">
        <IconX :size="20" :stroke-width="1.8" aria-hidden="true" />
      </button>
      <img v-if="src" class="viewer-image" :src="src" :alt="fileName" @click.stop />
      <p v-else class="viewer-empty">
        {{ loading ? '正在加载图片…' : `图片「${fileName}」文件不存在，可能已被清理，请重新粘贴` }}
      </p>
    </div>
  </Teleport>
</template>

<style scoped>
.viewer {
  position: fixed;
  z-index: 10000;
  inset: 0;
  display: grid;
  place-items: center;
  /* safe：万一内容仍高出视口，退化为贴顶对齐而不是两个方向都裁掉 */
  align-items: safe center;
  padding: 48px;
  background: rgb(0 0 0 / 88%);
}
.viewer-image {
  /* 视口单位不依赖 grid 居中容器的百分比解析；calc 里的 96px 对应 padding 上下/左右各 48px */
  max-width: calc(100vw - 96px);
  max-height: calc(100vh - 96px);
  object-fit: contain;
  border-radius: var(--radius-control);
  cursor: default;
}
.viewer-close {
  position: absolute;
  top: 16px;
  right: 16px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgb(255 255 255 / 12%);
  color: rgb(255 255 255 / 82%);
  cursor: pointer;
}
.viewer-close:hover {
  background: rgb(255 255 255 / 22%);
  color: #fff;
}
.viewer-empty {
  margin: 0;
  color: rgb(255 255 255 / 65%);
  font-size: 14px;
}
</style>
