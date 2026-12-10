<script setup lang="ts">
/**
 * 项目规范／记忆编辑：正文落在 `~/.parallax/projects/<projectId>/context.md`。
 *
 * 多个 Bot 选择同一项目时编辑的是同一份文件；内容随项目资料一起注入 Bot 上下文，
 * 修改从该 Bot 的下一次执行生效。
 */
import { computed, onMounted, ref } from 'vue'
import { PROJECT_CONTEXT_MAX_CHARS, type Project, type ProjectContextSnapshot } from '@shared/project-protocol'
import { showToast } from '../../../services/toast'

const props = defineProps<{ project: Project }>()
const emit = defineEmits<{ close: [] }>()

const snapshot = ref<ProjectContextSnapshot | null>(null)
const draft = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const notice = ref('')

const dirty = computed(() => snapshot.value !== null && draft.value.trim() !== snapshot.value.content)
const overLimit = computed(() => draft.value.length > PROJECT_CONTEXT_MAX_CHARS)

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const next = await window.parallax.projects.context(props.project.id)
    snapshot.value = next
    draft.value = next.content
  } catch (value) {
    error.value = `读取失败：${errorText(value)}`
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (saving.value || loading.value || overLimit.value) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const next = await window.parallax.projects.saveContext(props.project.id, draft.value)
    snapshot.value = next
    draft.value = next.content
    notice.value = '已保存，下次执行生效'
  } catch (value) {
    const detail = errorText(value)
    error.value = `保存失败：${detail}`
    showToast(`项目规范保存失败：${detail}`, 'error')
  } finally {
    saving.value = false
  }
}

function requestClose(): void {
  if (dirty.value && !window.confirm('有未保存的修改，确定关闭？')) return
  emit('close')
}

onMounted(() => { void load() })
</script>

<template>
  <Teleport to="body">
    <div class="project-context-overlay" @keydown.esc.stop.prevent="requestClose" @click.self="requestClose">
      <section class="project-context" role="dialog" aria-modal="true"
               :aria-label="`${project.name} 的规范／记忆`">
        <header class="project-context-head">
          <div class="project-context-title">
            <h2>{{ project.name }} · 规范／记忆</h2>
          </div>
          <button class="project-context-close" type="button" aria-label="关闭" @click="requestClose">×</button>
        </header>

        <p class="project-context-hint">
          规范内容将随项目信息一同加入上下文。
        </p>

        <textarea v-model="draft" class="project-context-field" spellcheck="false"
                  :disabled="loading" aria-label="项目规范与记忆"
                  placeholder="例如：使用中文注释与文档，保持现有文件编码。"/>

        <p v-if="notice" class="project-context-notice">{{ notice }}</p>
        <p v-if="error" class="project-context-error" role="alert">{{ error }}</p>

        <footer class="project-context-actions">
          <span class="project-context-count" :class="{ over: overLimit }">
            {{ draft.length }} / {{ PROJECT_CONTEXT_MAX_CHARS }}
          </span>
          <span class="project-context-spacer"/>
          <button class="project-context-btn" type="button" :disabled="saving" @click="requestClose">关闭</button>
          <button class="project-context-btn primary" type="button"
                  :disabled="saving || loading || !dirty || overLimit" @click="save">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.project-context-overlay {
  position: fixed;
  z-index: 1100;
  inset: 0;
  display: grid;
  place-items: center;
  align-items: safe center;
  padding: 24px;
  background: rgb(0 0 0 / 48%);
  backdrop-filter: blur(3px);
}

.project-context {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(680px, calc(100vw - 48px));
  height: min(640px, calc(100vh - 48px));
  padding: 18px 20px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}

.project-context-head { display: flex; align-items: flex-start; gap: 10px; }
.project-context-title { flex: 1; min-width: 0; }
.project-context-title h2 { margin: 0; color: var(--heading); font-size: 15px; font-weight: 600; }
.project-context-close { flex: none; width: 28px; height: 28px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); font-size: 18px; line-height: 1; cursor: pointer; }
.project-context-close:hover { background: var(--hover); color: var(--ink); }

.project-context-hint { margin: 8px 0 8px; color: var(--ink3); font-size: 11px; line-height: 1.6; }

.project-context-field {
  flex: 1;
  min-height: 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--surface);
  color: var(--body);
  font: 12px/1.7 var(--font-code);
  resize: none;
}
.project-context-field:focus { border-color: var(--line); }

.project-context-notice { margin: 8px 0 0; color: var(--ok); font-size: 11px; }
.project-context-error { margin: 8px 0 0; color: var(--danger); font-size: 11px; }

.project-context-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.project-context-count { color: var(--ink3); font: 11px var(--font-code); }
.project-context-count.over { color: var(--danger); }
.project-context-spacer { flex: 1; }
.project-context-btn { padding: 5px 12px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--raised); color: var(--ink2); font-size: 11.5px; cursor: pointer; }
.project-context-btn:hover { background: var(--hover); color: var(--ink); }
.project-context-btn.primary { border-color: transparent; background: var(--ok); color: var(--check-ink); }
.project-context-btn:focus-visible { outline: 2px solid var(--ok); outline-offset: 2px; }
.project-context-btn:disabled { opacity: 0.5; cursor: default; }
</style>
