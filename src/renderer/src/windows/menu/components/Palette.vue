<script setup lang="ts">
/**
 * 输入框辅助面板 UI：共用命令与 Bot 提示。
 * 头部计数行 + 最多 6 行的列表（高 34/行），
 * 键盘选中与鼠标悬停相互独立（hover 不改 selectedIndex）。
 * 只渲染 + 上报点击，过滤与键盘导航在 panel.ts 控制器里。
 */
import { nextTick, ref, watch } from 'vue'
import type { PaletteItem } from '../../../services/palette-filter'

const props = withDefaults(defineProps<{
  /** 头部标题（含计数，如「命令（12）」） */
  title: string
  items: PaletteItem[]
  selectedIndex: number
  prefix?: string
}>(), { prefix: '/' })

const emit = defineEmits<{ select: [index: number] }>()

const list = ref<HTMLElement | null>(null)

/** 键盘移动后保证选中行可见（对齐 Flutter 80ms 自动滚动，用最近邻滚动等价） */
watch(
  () => props.selectedIndex,
  async (index) => {
    await nextTick()
    const el = list.value
    const row = el?.children[index] as HTMLElement | undefined
    if (!el || !row) return
    const top = row.offsetTop
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + row.offsetHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = top + row.offsetHeight - el.clientHeight
    }
  },
)
</script>

<template>
  <div class="palette" role="listbox" :aria-label="title">
    <p class="palette-head">{{ title }}</p>
    <div ref="list" class="palette-list">
      <div
        v-for="(item, index) in items"
        :key="item.name"
        role="option"
        :aria-selected="index === selectedIndex"
        class="palette-row"
        :class="{ selected: index === selectedIndex }"
        @click="emit('select', index)"
      >
        <img v-if="typeof item.icon === 'string'" class="avatar" :src="item.icon"
             :style="item.iconBg ? { background: item.iconBg } : undefined" alt="" />
        <span class="identity" :class="{ 'with-tag': item.tag }">
          <span class="name">{{ prefix === '@' ? '' : prefix }}{{ item.name }}</span>
          <span v-if="item.tag" class="tag" :title="item.tag">{{ item.tag }}</span>
        </span>
        <component v-if="item.icon && typeof item.icon !== 'string'" :is="item.icon" class="icon" :size="16" :stroke-width="1.8" aria-hidden="true" />
        <span class="description">{{ item.description }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.palette {
  max-height: 244px;
  margin-bottom: 8px;
  padding-bottom: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.palette-head {
  display: flex;
  align-items: center;
  height: 32px;
  margin: 0;
  padding: 0 22px;
  color: var(--ink2);
  font-size: 12px;
}
.palette-list {
  position: relative;
  max-height: 204px;
  padding: 0 10px;
  overflow-y: auto;
}
.palette-row {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--radius-control);
  cursor: pointer;
}
.palette-row.selected,
.palette-row:hover {
  background: var(--hover);
}
.identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  width: 126px;
  min-width: 0;
}
.identity.with-tag {
  width: 150px;
  max-width: 60%;
}
.name {
  min-width: 0;
  overflow: hidden;
  color: var(--ink2);
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.palette-row.selected .name {
  color: var(--ink);
  font-weight: 600;
}
.tag {
  flex: none;
  max-width: 110px;
  overflow: hidden;
  padding: 1px 3px;
  border-radius: var(--radius-tag);
  background: var(--tag-bg);
  color: var(--tag-fg);
  font-size: var(--font-size-bot-hint-tag);
  font-weight: 400;
  line-height: 1.3;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.icon,
.avatar {
  flex: none;
  width: 16px;
  height: 16px;
}
.avatar {
  margin-right: 7px;
  object-fit: cover;
  border-radius: var(--radius-control);
}
.icon {
  margin-left: 7px;
  opacity: 0.72;
}
.description {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  margin-left: 7px;
  color: var(--ink3);
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
