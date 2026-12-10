<script setup lang="ts">
/**
 * 新建 / 编辑项目：只有名称（必填）、描述、地址三个字段。
 *
 * 地址仅作为上下文资料与目录浏览入口，不改变工具的工作目录或文件权限。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Project, ProjectDraft } from '@shared/project-protocol'
import { showToast } from '../../../services/toast'

const props = defineProps<{ project: Project | null }>()
const emit = defineEmits<{ close: []; saved: [project: Project] }>()

const NAME_MAX = 40
const DESCRIPTION_MAX = 500
const ADDRESS_MAX = 512

const draft = ref<ProjectDraft>({
  name: props.project?.name ?? '',
  description: props.project?.description ?? '',
  address: props.project?.address ?? '',
})
const saving = ref(false)
const error = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

const isEdit = computed(() => props.project !== null)
const nameInvalid = computed(() => !draft.value.name.trim())
const overLimit = computed(() => draft.value.name.length > NAME_MAX
  || draft.value.description.length > DESCRIPTION_MAX
  || draft.value.address.length > ADDRESS_MAX)

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

async function save(): Promise<void> {
  if (saving.value) return
  if (nameInvalid.value) {
    error.value = '项目名称不能为空'
    nameInput.value?.focus()
    return
  }
  if (overLimit.value) {
    error.value = `超出字数上限：名称 ${NAME_MAX}、描述 ${DESCRIPTION_MAX}、地址 ${ADDRESS_MAX}`
    return
  }
  saving.value = true
  error.value = ''
  try {
    // 提交前构造普通对象：不能把响应式代理传给 IPC
    const payload: ProjectDraft = {
      name: draft.value.name.trim(),
      description: draft.value.description.trim(),
      address: draft.value.address.trim(),
    }
    const saved = props.project
      ? await window.parallax.projects.update(props.project.id, payload)
      : await window.parallax.projects.create(payload)
    emit('saved', saved)
  } catch (value) {
    const detail = errorText(value)
    error.value = `保存失败：${detail}`
    showToast(`项目保存失败：${detail}`, 'error')
  } finally {
    saving.value = false
  }
}

async function remove(): Promise<void> {
  const project = props.project
  if (!project) return
  if (!window.confirm(`确定删除项目「${project.name}」？所有 Bot 对该项目的选择会变回「无项目」，规范／记忆文件一并删除。`)) return
  saving.value = true
  try {
    await window.parallax.projects.remove(project.id)
    showToast(`已删除项目：${project.name}`)
    emit('close')
  } catch (value) {
    error.value = `删除失败：${errorText(value)}`
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void nextTick(() => nameInput.value?.focus())
})
</script>

<template>
  <Teleport to="body">
    <div class="project-form-overlay" @keydown.esc.stop.prevent="emit('close')" @click.self="emit('close')">
      <section class="project-form" role="dialog" aria-modal="true"
               :aria-label="isEdit ? '编辑项目' : '新建项目'">
        <header class="project-form-head">
          <h2>{{ isEdit ? '编辑项目' : '新建项目' }}</h2>
          <button class="project-form-close" type="button" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div class="project-field">
          <label for="project-name">名称<i aria-hidden="true">*</i></label>
          <input id="project-name" ref="nameInput" v-model="draft.name" type="text" spellcheck="false"
                 :maxlength="NAME_MAX" placeholder="例如 Parallax" @keydown.enter.prevent="save"/>
          <span class="project-field-hint">必填，最多 {{ NAME_MAX }} 字</span>
        </div>

        <div class="project-field">
          <label for="project-desc">描述</label>
          <textarea id="project-desc" v-model="draft.description" spellcheck="false" rows="3"
                    :maxlength="DESCRIPTION_MAX" placeholder="一句话说明项目做什么，会连同名称、地址提供给 Bot"/>
        </div>

        <div class="project-field">
          <label for="project-address">地址</label>
          <input id="project-address" v-model="draft.address" class="is-code" type="text" spellcheck="false"
                 :maxlength="ADDRESS_MAX" placeholder="本地文件夹绝对路径，可留空"/>
          <span class="project-field-hint">只用于给 Bot 提供资料与浏览目录，不会改变工具的工作目录</span>
        </div>

        <p v-if="error" class="project-form-error" role="alert">{{ error }}</p>

        <footer class="project-form-actions">
          <button v-if="isEdit" class="project-btn danger" type="button" :disabled="saving" @click="remove">
            删除项目
          </button>
          <span class="project-form-spacer"/>
          <button class="project-btn" type="button" :disabled="saving" @click="emit('close')">取消</button>
          <button class="project-btn primary" type="button" :disabled="saving || nameInvalid || overLimit"
                  @click="save">{{ saving ? '保存中…' : '保存' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.project-form-overlay {
  position: fixed;
  z-index: 1100;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgb(0 0 0 / 48%);
  backdrop-filter: blur(3px);
}

.project-form {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(460px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  gap: 10px;
  padding: 18px 20px 14px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}

.project-form-head { display: flex; align-items: center; gap: 8px; }
.project-form-head h2 { flex: 1; margin: 0; color: var(--heading); font-size: 15px; font-weight: 600; }
.project-form-close { width: 28px; height: 28px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); font-size: 18px; line-height: 1; cursor: pointer; }
.project-form-close:hover { background: var(--hover); color: var(--ink); }

.project-field { display: flex; flex-direction: column; gap: 5px; }
.project-field label { color: var(--ink2); font-size: 11px; }
.project-field label i { color: var(--danger); font-style: normal; }
.project-field input, .project-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--surface);
  color: var(--body);
  font: 12px/1.6 inherit;
}
.project-field input.is-code { font-family: var(--font-code); }
.project-field textarea { resize: vertical; min-height: 60px; }
.project-field input:focus, .project-field textarea:focus { border-color: var(--line); }
.project-field-hint { color: var(--ink3); font-size: 10px; }

.project-form-error { margin: 0; color: var(--danger); font-size: 11px; }
.project-form-actions { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.project-form-spacer { flex: 1; }
.project-btn { padding: 5px 12px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--raised); color: var(--ink2); font-size: 11.5px; cursor: pointer; }
.project-btn:hover { background: var(--hover); color: var(--ink); }
.project-btn.primary { border-color: transparent; background: var(--ok); color: var(--check-ink); }
.project-btn.danger { border-color: transparent; background: var(--danger); color: var(--check-ink); }
.project-btn.primary:hover, .project-btn.danger:hover { filter: brightness(0.94); }
.project-btn:focus-visible { outline: 2px solid var(--ok); outline-offset: 2px; }
.project-btn:disabled { opacity: 0.5; cursor: default; }
</style>
