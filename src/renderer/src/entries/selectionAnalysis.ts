import { createApp } from 'vue'
import '@renderer/styles/tokens.css'
import '@renderer/styles/base.css'
import { initializeMenuTheme } from '@renderer/services/menu-theme'
import SelectionAnalysisApp from '@renderer/windows/selection-analysis/SelectionAnalysisApp.vue'

async function boot(): Promise<void> {
  const [selected] = await Promise.all([
    window.parallax.session.analysisText().catch(() => null),
    initializeMenuTheme(),
  ])
  createApp(SelectionAnalysisApp, { selected }).mount('#app')
}

void boot()
