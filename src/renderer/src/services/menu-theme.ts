import type { ThemeName } from '@shared/types'

/** 两个常驻窗口共用主题初始化与订阅，防止首次读取覆盖稍后收到的新主题。 */
export async function initializeMenuTheme(): Promise<void> {
  let changed = false
  const apply = (theme: ThemeName): void => {
    document.documentElement.dataset.theme = theme
  }
  const unsubscribe = window.parallax.prefs.onMenuThemeChanged((theme) => {
    changed = true
    apply(theme)
  })
  window.addEventListener('beforeunload', unsubscribe, { once: true })
  try {
    const theme = await window.parallax.prefs.getMenuTheme()
    if (!changed) apply(theme)
  } catch {
    if (!changed) apply('dark')
  }
}
