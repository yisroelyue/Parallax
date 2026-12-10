<script setup lang="ts">
/**
 * 输入框上方的附件条：Flutter `ChatAttachmentPreview` 的移植。
 * 76×76 缩略图 / 加载中 / 失败三态，右上角删除，点击缩略图查看；
 * 非图片显示文件图标 + 名称 + 大小。状态与动作由父级驱动。
 */
import { IconFileText } from '@tabler/icons-vue'
import type { PendingAttachment } from '../../../services/attachments'

defineProps<{
  items: PendingAttachment[]
  /** 短暂提示（数量/大小/重复），为空不渲染 */
  error: string | null
}>()

const emit = defineEmits<{
  remove: [item: PendingAttachment]
  open: [item: PendingAttachment]
}>()

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}
</script>

<template>
  <div v-if="items.length || error" class="strip">
    <p v-if="error" class="strip-error">{{ error }}</p>
    <div v-if="items.length" class="strip-row">
      <div
        v-for="item in items"
        :key="item.id"
        class="attachment"
      >
      <button
        type="button"
        class="thumb"
        :class="{ error: item.status === 'error' }"
        :title="item.fileName"
        @click="item.status === 'ready' && emit('open', item)"
      >
        <template v-if="item.status === 'loading'">
          <i class="spinner" />
        </template>
        <template v-else-if="item.status === 'error'">
          <span class="broken">!</span>
        </template>
        <template v-else-if="item.previewUrl">
          <img class="preview" :src="item.previewUrl" alt="" />
        </template>
        <template v-else>
          <span class="file">
            <IconFileText :size="22" :stroke-width="1.8" aria-hidden="true" />
            <b>{{ item.fileName }}</b>
            <small>{{ sizeLabel(item.sizeBytes) }}</small>
          </span>
        </template>
      </button>
      <button type="button" class="remove" aria-label="移除附件" title="移除附件" @click.stop="emit('remove', item)">×</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.strip {
  margin-bottom: 6px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
}
.strip-error {
  margin: 0 0 6px;
  color: var(--danger);
  font-size: 13px;
}
.strip-row {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 1px;
}
.attachment {
  position: relative;
  flex: none;
}
.thumb {
  display: block;
  width: 76px;
  height: 76px;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--sunken);
}
.thumb.error { padding: 0; }
.preview {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.spinner {
  display: block;
  width: 18px;
  height: 18px;
  margin: 0 auto;
  border: 2px solid var(--line);
  border-top-color: var(--ink3);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
.broken {
  color: var(--ink3);
  font-size: 20px;
}
.file {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 6px;
}
.file svg {
  width: 22px;
  height: 22px;
  opacity: 0.72;
}
.file b {
  overflow: hidden;
  max-width: 100%;
  margin-top: 4px;
  color: var(--ink2);
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.file small {
  margin-top: 2px;
  color: var(--ink3);
  font-size: 10px;
}
.remove {
  position: absolute;
  top: 3px;
  right: 3px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font-size: 18px;
  cursor: pointer;
}
.remove:hover { background: var(--sunken); }
</style>
