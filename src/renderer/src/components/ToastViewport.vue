<script setup lang="ts">
import { IconCheck, IconX } from '@tabler/icons-vue'
import { ref, watch } from 'vue'
import { toastState } from '../services/toast'

const message = toastState.message
const kind = toastState.kind
const viewport = ref<HTMLElement | null>(null)

// Toast 进入浏览器顶层，保证原生模态弹窗打开时仍能显示提示。
watch([message, viewport], ([text, element]) => {
  if (!text || !element) return
  element.hidePopover()
  element.showPopover()
}, { flush: 'post' })
</script>

<template>
  <Teleport to="body">
    <Transition name="toast">
      <div v-if="message" ref="viewport" popover="manual" class="toast-viewport" aria-live="polite" role="status">
        <div class="toast-content" :class="`toast-${kind}`">
          <span class="toast-icon" aria-hidden="true">
            <IconCheck v-if="kind === 'success'" :size="15" :stroke-width="2.8" />
            <IconX v-else :size="15" :stroke-width="2.8" />
          </span>
          <span>{{ message }}</span>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style>
.toast-viewport {
  position: fixed;
  z-index: 10000;
  left: 0;
  right: 0;
  bottom: 20vh;
  top: auto;
  width: auto;
  margin: 0;
  border: 0;
  overflow: visible;
  background: transparent;
  display: flex;
  justify-content: center;
  padding: 0 24px;
  pointer-events: none;
}

.toast-content {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(520px, calc(100vw - 48px));
  padding: 14px 20px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-card);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
  color: var(--ink);
  font-size: 14px;
  line-height: 1.5;
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 160ms ease-out;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}

.toast-icon {
  flex: none;
  display: grid;
  width: 23px;
  height: 23px;
  place-items: center;
  border-radius: 50%;
  background: var(--ok);
  color: var(--check-ink);
}

.toast-error .toast-icon { background: var(--danger); }

@media (prefers-reduced-motion: reduce) {
  .toast-enter-active,
  .toast-leave-active { transition: none; }
}
</style>
