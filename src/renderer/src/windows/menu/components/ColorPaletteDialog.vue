<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { IconX } from '@tabler/icons-vue'
import { showToast } from '../../../services/toast'

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const copied = ref('')
const families = [
  ['red', '红色'], ['orange', '橙色'], ['yellow', '黄色'], ['green', '绿色'],
  ['cyan', '青色'], ['blue', '蓝色'], ['purple', '紫色'], ['gray', '中性色'],
] as const
const groups = ref<Array<{ name: string; colors: Array<{ token: string; hex: string }> }>>([])
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
let copyVersion = 0

async function copyColor(hex: string): Promise<void> {
  const version = ++copyVersion
  clearTimeout(feedbackTimer)
  try {
    await navigator.clipboard.writeText(hex)
    if (version !== copyVersion) return
    copied.value = hex
    showToast(`已复制 ${hex}`)
  } catch {
    if (version !== copyVersion) return
    copied.value = ''
    showToast('复制失败，请重试', 'error')
  }
  feedbackTimer = setTimeout(() => {
    copied.value = ''
  }, 2000)
}

function close(): void {
  dialog.value?.close()
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  // 捕获 Esc，避免关闭色板时同时取消当前对话回合。
  event.preventDefault()
  event.stopPropagation()
  close()
}

function onBackdropClick(event: MouseEvent): void {
  if (event.target !== dialog.value || !dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
}

onMounted(() => {
  const styles = getComputedStyle(document.documentElement)
  groups.value = ['极浅', '浅色', '轻柔', '柔和', '明亮', '标准', '浓郁', '深色', '暗色', '浓色'].map((name, index) => ({
    name,
    colors: families.map(([key]) => {
      const token = `--palette-${key}-${index + 1}`
      return { token, hex: styles.getPropertyValue(token).trim().toUpperCase() }
    }),
  }))
  dialog.value?.showModal()
  dialog.value?.focus({ preventScroll: true })
  window.addEventListener('keydown', onKeydown, true)
})

onBeforeUnmount(() => {
  copyVersion++
  clearTimeout(feedbackTimer)
  window.removeEventListener('keydown', onKeydown, true)
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" class="color-palette-dialog" tabindex="-1" aria-labelledby="color-palette-title"
          aria-describedby="color-palette-feedback" @cancel.prevent="close" @click="onBackdropClick">
    <header class="palette-header">
      <h2 id="color-palette-title">调色板</h2>
      <button class="palette-close" type="button" aria-label="关闭调色板" @click="close">
        <IconX :size="20" />
      </button>
    </header>
    <div class="palette-colors">
      <section v-for="group in groups" :key="group.name" class="palette-group" :aria-label="group.name">
        <h3>{{ group.name }}</h3>
        <div class="palette-grid">
          <button v-for="color in group.colors" :key="color.token" class="palette-color" type="button"
                  :class="{ copied: copied === color.hex }" :aria-label="`复制 ${color.hex}`"
                  :title="`复制 ${color.hex}`" @click="copyColor(color.hex)">
            <span class="palette-swatch" :style="{ backgroundColor: `var(${color.token})` }" aria-hidden="true" />
            <span class="palette-hex">{{ color.hex }}</span>
          </button>
        </div>
      </section>
    </div>
  </dialog>
</template>

<style scoped>
.color-palette-dialog {
  width: 80vw;
  height: 80vh;
  max-width: 80vw;
  max-height: 80vh;
  margin: auto;
  padding: 24px;
  box-sizing: border-box;
  overflow: hidden;
  outline: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--surface);
  color: var(--ink);
  font-family: var(--font-ui);
  box-shadow: var(--shadow-pop);
}
.color-palette-dialog[open] { display: flex; flex-direction: column; }
.color-palette-dialog::backdrop { background: var(--dialog-overlay); }
.palette-header { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; gap: 16px; }
.palette-header h2 { margin: 0; font-size: 20px; font-weight: 600; }
.palette-close {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  cursor: pointer;
}
.palette-close:hover { background: var(--hover); color: var(--ink); }
.palette-feedback { flex-shrink: 0; margin: 8px 0 20px; color: var(--ink2); font-size: 13px; }
.palette-colors { display: grid; flex: 1; min-height: 0; min-width: 0; align-content: start; gap: 16px; padding: 4px; overflow: auto; }
.palette-group { width: max-content; margin-inline: auto; }
.palette-group h3 { margin: 0 0 6px; color: var(--ink2); font-size: 12px; font-weight: 500; }
.palette-grid { display: grid; grid-template-columns: repeat(8, 100px); gap: 10px; }
.palette-color {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 7px;
  min-width: 0;
  padding: 4px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard);
}
.palette-color:hover { background: var(--hover); }
.palette-color.copied { background: var(--ok-soft); }
.palette-color:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.palette-close:focus-visible { outline: none; background: var(--hover); color: var(--ink); }
.palette-color:active .palette-swatch { transform: scale(0.96); }
.palette-swatch { display: block; height: 48px; border-radius: var(--radius-tag); box-shadow: inset 0 0 0 1px var(--line-soft); }
.palette-hex { font-size: 12px; font-variant-numeric: tabular-nums; text-align: center; }
@media (max-width: 480px) {
  .color-palette-dialog { padding: 16px; }
  .palette-grid { gap: 4px; }
  .palette-color { padding: 2px; }
  .palette-hex { font-size: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .palette-color { transition: none; }
  .palette-color:active .palette-swatch { transform: none; }
}
</style>
