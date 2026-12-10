import { ref } from 'vue'

export type ToastKind = 'success' | 'error'

/** 默认持续时间（毫秒）。 */
const DEFAULT_DURATION = 2600

const message = ref('')
const kind = ref<ToastKind>('success')
let timer: ReturnType<typeof setTimeout> | null = null

/** 在当前窗口底部居中显示一条短暂提示；duration 为持续时间（毫秒），非法值回退默认。 */
export function showToast(
  text: string,
  variant: ToastKind = 'success',
  duration = DEFAULT_DURATION
): void {
  const value = text.trim()
  if (!value) return
  const ms = Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_DURATION
  message.value = value
  kind.value = variant
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    message.value = ''
    timer = null
  }, ms)
}

export const toastState = { message, kind }
