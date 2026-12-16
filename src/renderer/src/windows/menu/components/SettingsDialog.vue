<script setup lang="ts">
/**
 * 设置弹窗：Flutter `_showAgentSettings` 的移植（原独立设置窗口合并进弹窗）。
 *
 * 分区：界面 / Agent 设置 / API 设置。
 * 保存语义：统一按「保存」写入并广播；
 * 深色主题随保存切换（弹窗内只改编辑态）。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { ApiProtocol, AppSettings, BrowserStatus, StartupAnimation } from '@shared/types'
import { PLATFORM_TEMPLATES } from '@shared/platform'
import { toPlain } from '@shared/plain'
import defaultAvatar from '@assets/svg/用户.svg'
import logoUrl from '@assets/logo.svg'

const emit = defineEmits<{ close: [] }>()
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
const activeTab = ref('界面')
const tabs = ['界面', 'Agent', 'API', '工具', '浏览器']

const draft = ref<AppSettings | null>(null)
const editingId = ref('')
const activeId = ref('')
const templateKey = ref('')
const themeDark = ref(false)
const startupAnimation = ref<StartupAnimation>('progress')
const previewKey = ref(0)
const previewLeaving = ref(false)
const previewVisible = ref(false)
let previewTimers: ReturnType<typeof setTimeout>[] = []

function replayStartupPreview(): void {
  previewTimers.forEach(clearTimeout)
  previewTimers = []
  previewVisible.value = true
  previewLeaving.value = false
  previewKey.value += 1
  // 与真实启动一致：停留 1.5s 后进入 600~650ms 的退场动画。
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    previewTimers.push(setTimeout(() => { previewVisible.value = false }, 1500))
    return
  }
  previewTimers.push(setTimeout(() => { previewLeaving.value = true }, 1500))
  previewTimers.push(setTimeout(() => { previewVisible.value = false }, 2150))
}
const obscureApiKey = ref(true)
const obscureSearchKey = ref(true)
const profileMenuOpen = ref(false)
const profileMenuRoot = ref<HTMLElement | null>(null)
const avatarFileInput = ref<HTMLInputElement | null>(null)

/** 受控浏览器（CDP 通道）：设置页只负责查询状态和拉起实例，登录在浏览器窗口里完成。 */
const browserStatus = ref<BrowserStatus | null>(null)
const browserBusy = ref(false)

async function refreshBrowserStatus(): Promise<void> {
  try {
    browserStatus.value = await window.parallax.browser.status()
  } catch (error) {
    browserStatus.value = {
      port: 9222,
      running: false,
      executable: null,
      profileDir: '',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

async function openControlledBrowser(): Promise<void> {
  if (browserBusy.value) return
  browserBusy.value = true
  try {
    browserStatus.value = await window.parallax.browser.open()
  } catch (error) {
    browserStatus.value = {
      port: browserStatus.value?.port ?? 9222,
      running: browserStatus.value?.running ?? false,
      executable: browserStatus.value?.executable ?? null,
      profileDir: browserStatus.value?.profileDir ?? '',
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    browserBusy.value = false
  }
}

/** 表单编辑态（切配置/保存前 stash 回条目） */
const form = reactive({
  name: '',
  protocol: 'openai' as ApiProtocol,
  apiKey: '',
  baseUrl: '',
  model: '',
})

const profiles = computed(() => draft.value?.profiles ?? [])
const editingProfile = computed(
  () => profiles.value.find((item) => item.id === editingId.value) ?? null,
)
const isActive = computed(() => editingId.value === activeId.value)

function profileLabel(id: string): string {
  const profile = profiles.value.find((item) => item.id === id)
  const name = profile?.name.trim()
  return name || '未命名配置'
}

function stashForm(): void {
  const editing = editingProfile.value
  if (!editing) return
  editing.name = form.name.trim()
  editing.protocol = form.protocol
  editing.baseUrl = form.baseUrl.trim()
  editing.apiKey = form.apiKey.trim()
  editing.model = form.model.trim()
}

function loadForm(id: string): void {
  const profile = profiles.value.find((item) => item.id === id)
  if (!profile) return
  form.name = profile.name
  form.protocol = profile.protocol
  form.apiKey = profile.apiKey
  form.baseUrl = profile.baseUrl
  form.model = profile.model
}

function selectProfile(id: string): void {
  profileMenuOpen.value = false
  if (!id || id === editingId.value) return
  stashForm()
  editingId.value = id
  loadForm(id)
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (!profileMenuRoot.value?.contains(event.target as Node)) profileMenuOpen.value = false
}

function addProfile(): void {
  if (!draft.value) return
  stashForm()
  const created = {
    id: `profile-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`,
    name: '新配置',
    protocol: 'openai' as ApiProtocol,
    baseUrl: '',
    apiKey: '',
    model: '',
  }
  draft.value.profiles.push(created)
  editingId.value = created.id
  loadForm(created.id)
}

function removeProfile(): void {
  if (!draft.value) return
  stashForm()
  const next = profiles.value.filter((item) => item.id !== editingId.value)
  if (!next.length) {
    // 保持「至少一条」不变式：删空时补回默认模板
    const template = PLATFORM_TEMPLATES.deepseek
    next.push({
      id: `profile-${Date.now()}`,
      name: template.name,
      protocol: template.protocol,
      baseUrl: template.baseUrl,
      apiKey: '',
      model: template.model,
    })
  }
  draft.value.profiles = next
  if (!next.some((item) => item.id === activeId.value)) activeId.value = next[0].id
  editingId.value = activeId.value
  loadForm(editingId.value)
}

function setActive(): void {
  activeId.value = editingId.value
}

/** 头像压缩目标边长：消息流内展示直径不足 40px，192px 足够且控制 settings.json 体积。 */
const AVATAR_EDGE = 192

/** 选图后居中裁方形并压成 JPEG data URL；选不出（解码失败等）回退清空。 */
async function pickAvatar(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !draft.value) return
  try {
    const bitmap = await createImageBitmap(file)
    const edge = Math.min(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = AVATAR_EDGE
    canvas.height = AVATAR_EDGE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d 不可用')
    ctx.drawImage(
      bitmap,
      (bitmap.width - edge) / 2,
      (bitmap.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      AVATAR_EDGE,
      AVATAR_EDGE,
    )
    bitmap.close()
    draft.value.userAvatar = canvas.toDataURL('image/jpeg', 0.85)
  } catch {
    draft.value.userAvatar = ''
  }
}

/** 模板填充：动作型下拉，选中即覆盖四字段并复位（不动 API Key）。 */
function applyTemplate(event: Event): void {
  const key = (event.target as HTMLSelectElement).value
  templateKey.value = ''
  if (!key) return
  const template = PLATFORM_TEMPLATES[key]
  if (!template) return
  const editing = editingProfile.value
  if (!editing) return
  editing.name = template.name
  editing.protocol = template.protocol
  editing.baseUrl = template.baseUrl
  editing.model = template.model
  loadForm(editing.id)
}

async function persist(): Promise<void> {
  const value = draft.value
  if (!value) return
  stashForm()
  value.activeProfileId = activeId.value
  // 传普通对象：draft 是 reactive 代理，跨 IPC 会「An object could not be cloned」
  const plain: AppSettings = toPlain(value)
  draft.value = await window.parallax.saveSettings(plain)
  // normalize 可能回收 id：表单按落盘结果重新对齐
  if (!draft.value.profiles.some((item) => item.id === editingId.value)) {
    editingId.value = draft.value.activeProfileId
  }
  activeId.value = draft.value.activeProfileId
  loadForm(editingId.value)
}

async function saveAll(): Promise<void> {
  await persist()
  await window.parallax.prefs.saveMenuTheme(themeDark.value)
  await window.parallax.prefs.saveStartupAnimation(startupAnimation.value)
  document.documentElement.dataset.theme = themeDark.value ? 'dark' : 'light'
  emit('close')
}

/** Esc 关闭：弹窗内焦点可能在任意输入框，统一在 document 上接。 */
function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  if (profileMenuOpen.value) {
    profileMenuOpen.value = false
    return
  }
  emit('close')
}

onMounted(async () => {
  document.addEventListener('keydown', handleKeydown, true)
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  const loaded = await window.parallax.getSettings()
  const copy: AppSettings = JSON.parse(JSON.stringify(loaded))
  draft.value = copy
  activeId.value = copy.activeProfileId
  editingId.value = copy.profiles.some((item) => item.id === copy.activeProfileId)
    ? copy.activeProfileId
    : copy.profiles[0]?.id ?? ''
  loadForm(editingId.value)
  themeDark.value = (await window.parallax.prefs.getMenuTheme()) === 'dark'
  startupAnimation.value = await window.parallax.prefs.getStartupAnimation()
  void refreshBrowserStatus()
})
watch(activeTab, (tab) => {
  if (tab === '浏览器') void refreshBrowserStatus()
})
onBeforeUnmount(() => {
  previewTimers.forEach(clearTimeout)
  document.removeEventListener('keydown', handleKeydown, true)
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})
</script>

<template>
  <Teleport to="body" :disabled="props.embedded">
  <div class="settings-overlay" :class="{ embedded: props.embedded }" @keydown.esc.stop.prevent="emit('close')" @click.self="emit('close')">
    <section v-if="draft" class="settings-panel" :class="{ embedded: props.embedded }" role="dialog" :aria-modal="!props.embedded" aria-label="设置">
      <header class="settings-head">
        <h2>设置</h2>
        <button type="button" class="settings-close" aria-label="关闭" @click="emit('close')">×</button>
      </header>
      <nav class="settings-tabs" aria-label="设置分类">
        <button v-for="tab in tabs" :key="tab" type="button" :class="{ active: activeTab === tab }" @click="activeTab = tab">{{ tab }}</button>
      </nav>
      <div class="settings-body">
        <!-- 界面 -->
        <section v-if="activeTab === '界面'" class="settings-card">
          <h3>用户信息</h3>
          <div class="settings-row">
            <span class="settings-label">昵称</span>
            <input
              v-model="draft.userName"
              class="settings-field"
              placeholder="user"
              maxlength="16"
            />
          </div>
          <div class="settings-row">
            <span class="settings-label">头像</span>
            <div class="settings-inline">
              <img
                class="settings-avatar-preview"
                :src="draft.userAvatar || defaultAvatar"
                alt="头像预览"
              />
              <button type="button" class="settings-action" @click="avatarFileInput?.click()">
                选择图片
              </button>
              <input
                ref="avatarFileInput"
                class="settings-avatar-input"
                type="file"
                accept="image/*"
                @change="pickAvatar"
              />
            </div>
          </div>
        </section>
        <section v-if="activeTab === '界面'" class="settings-card">
          <h3>界面</h3>
          <div class="settings-row">
            <span class="settings-label">资料窗口位置</span>
            <select v-model="draft.sidePanelSide" class="settings-select" aria-label="资料窗口位置">
              <option value="left">左侧</option>
              <option value="right">右侧</option>
            </select>
          </div>
          <label class="settings-switch-row">
            <span>深色主题</span>
            <input v-model="themeDark" type="checkbox" class="switch" />
          </label>
          <div class="settings-row">
            <span class="settings-label">启动动画</span>
            <div class="settings-inline">
              <select v-model="startupAnimation" class="settings-select">
                <option value="pulse">脉冲 · 上浮退场</option>
                <option value="tiles">模块 · 轻微放大</option>
                <option value="type">字标 · 内容接力</option>
                <option value="progress">进度 · 单向完成</option>
              </select>
              <button type="button" class="settings-action" @click="replayStartupPreview">预览</button>
            </div>
          </div>
        </section>

        <!-- Agent 设置 -->
        <section v-if="activeTab === 'Agent'" class="settings-card">
          <p class="settings-sublabel agent-sublabel">自定义系统提示词</p>
          <textarea v-model="draft.agentSystemPrompt" class="settings-area" spellcheck="false" />
          <p class="settings-sublabel agent-sublabel">自定义使用规范</p>
          <textarea v-model="draft.agentUsageRules" class="settings-area" spellcheck="false" />
        </section>

        <!-- 工具配置：联网搜索为其中一项，沿用统一保存流程。 -->
        <section v-if="activeTab === '工具'" class="settings-card">
          <h3>联网搜索</h3>
          <p class="settings-sublabel browser-hint">通过 DeepSeek 搜索和读取网页，供支持工具调用的聊天模型使用。需要 DeepSeek 官方 API Key，搜索与网页读取单独计费。</p>
          <div class="settings-row">
            <label for="web-search-key" class="settings-label">API Key</label>
            <div class="settings-inline">
              <input id="web-search-key" v-model="draft.webSearchApiKey" class="settings-field" :type="obscureSearchKey ? 'password' : 'text'" autocomplete="off" spellcheck="false" placeholder="DeepSeek 官方 API Key" />
              <button type="button" class="settings-toggle" :aria-pressed="!obscureSearchKey" @click="obscureSearchKey = !obscureSearchKey">{{ obscureSearchKey ? '显示' : '隐藏' }}</button>
            </div>
          </div>
          <p class="settings-sublabel browser-hint">保存后立即生效；留空可清除密钥。切换聊天模型不会改变此配置。</p>
        </section>

        <!-- API 设置 -->
        <section v-if="activeTab === 'API'" class="settings-card">
          <h3>API 设置</h3>
          <div class="settings-row">
            <span class="settings-label">配置</span>
            <div class="settings-inline">
              <div ref="profileMenuRoot" class="settings-profile-picker">
                <button
                  type="button"
                  class="settings-profile-trigger"
                  role="combobox"
                  aria-label="切换 API 配置"
                  aria-haspopup="listbox"
                  :aria-expanded="profileMenuOpen"
                  @click="profileMenuOpen = !profileMenuOpen"
                >
                  <span class="settings-profile-trigger-label">
                    <span v-if="editingId === activeId" class="settings-profile-dot" aria-hidden="true" />
                    {{ profileLabel(editingId) }}
                  </span>
                  <span class="settings-profile-chevron" :class="{ open: profileMenuOpen }" aria-hidden="true" />
                </button>
                <div v-if="profileMenuOpen" class="settings-profile-menu" role="listbox" aria-label="API 配置">
                  <button
                    v-for="item in profiles"
                    :key="item.id"
                    type="button"
                    class="settings-profile-option"
                    :class="{ selected: item.id === editingId }"
                    role="option"
                    :aria-selected="item.id === editingId"
                    @click="selectProfile(item.id)"
                  >
                    <span class="settings-profile-option-name">
                      <span v-if="item.id === activeId" class="settings-profile-dot" aria-hidden="true" />
                      <span v-else class="settings-profile-dot placeholder" aria-hidden="true" />
                      {{ profileLabel(item.id) }}
                    </span>
                    <span v-if="item.id === activeId" class="settings-profile-current">当前使用</span>
                  </button>
                </div>
              </div>
              <button type="button" class="settings-action" @click="addProfile">新增</button>
              <button type="button" class="settings-action danger" @click="removeProfile">删除</button>
              <button type="button" class="settings-action" :disabled="isActive" @click="setActive">
                设为当前使用
              </button>
            </div>
          </div>
          <div class="settings-row">
            <span class="settings-label">名称</span>
            <input v-model="form.name" class="settings-field" placeholder="如：DeepSeek 官方" />
          </div>
          <div class="settings-row">
            <span class="settings-label">协议</span>
            <select v-model="form.protocol" class="settings-select">
              <option value="openai">OpenAI 兼容</option>
              <option value="anthropic">Anthropic</option>
            </select>
          </div>
          <div class="settings-row">
            <span class="settings-label">模板填充</span>
            <select :value="templateKey" class="settings-select" @change="applyTemplate">
              <option value="">选择内置平台一键填充（可选）</option>
              <option v-for="(template, key) in PLATFORM_TEMPLATES" :key="key" :value="key">
                {{ template.name }}
              </option>
            </select>
          </div>
          <div class="settings-row">
            <span class="settings-label">API Key</span>
            <div class="settings-inline">
              <input
                v-model="form.apiKey"
                class="settings-field"
                :type="obscureApiKey ? 'password' : 'text'"
                placeholder="sk-..."
                spellcheck="false"
              />
              <button type="button" class="settings-toggle" @click="obscureApiKey = !obscureApiKey">
                {{ obscureApiKey ? '显示' : '隐藏' }}
              </button>
            </div>
          </div>
          <div class="settings-row">
            <span class="settings-label">模型</span>
            <input v-model="form.model" class="settings-field" placeholder="deepseek-chat" spellcheck="false" />
          </div>
          <div class="settings-row">
            <span class="settings-label">Chat API</span>
            <input
              v-model="form.baseUrl"
              class="settings-field"
              placeholder="https://api.deepseek.com/v1/chat/completions"
              spellcheck="false"
            />
          </div>
        </section>

        <!-- 浏览器 -->
        <section v-if="activeTab === '浏览器'" class="settings-card">
          <h3>自动化浏览器</h3>
          <p class="settings-sublabel browser-hint">
            Agent 可按需自行启动和操作受控浏览器，Bot 可通过 browser 工具组获得同样能力；也可以在这里提前打开并登录站点。
            它的登录状态保存在独立 profile 里，登录一次即可长期使用。
          </p>
          <div class="settings-row">
            <span class="settings-label">状态</span>
            <span class="browser-state" :class="{ running: browserStatus?.running }">
              <span class="browser-dot" aria-hidden="true" />
              {{ browserBusy ? '正在启动…' : browserStatus?.running ? '运行中' : '未运行' }}
            </span>
          </div>
          <div class="settings-row">
            <span class="settings-label">浏览器</span>
            <span class="settings-sublabel browser-meta">{{ browserStatus?.executable ?? '未找到 Chrome / Edge' }}</span>
          </div>
          <div class="settings-row">
            <span class="settings-label">配置目录</span>
            <span class="settings-sublabel browser-meta">{{ browserStatus?.profileDir || '—' }}</span>
          </div>
          <div class="settings-row">
            <span class="settings-label" />
            <div class="settings-inline">
              <button
                type="button"
                class="settings-action"
                :disabled="browserBusy || !browserStatus?.executable"
                @click="openControlledBrowser"
              >
                {{ browserStatus?.running ? '打开自动化浏览器' : '启动自动化浏览器' }}
              </button>
              <button type="button" class="settings-action" :disabled="browserBusy" @click="refreshBrowserStatus">
                刷新状态
              </button>
            </div>
          </div>
          <p v-if="browserStatus?.error" class="browser-error">{{ browserStatus.error }}</p>
        </section>

      </div>
      <footer class="settings-foot">
        <button type="button" class="settings-save" @click="saveAll">保存</button>
      </footer>
    </section>
  </div>
  <div
    v-if="previewVisible"
    :key="previewKey"
    class="startup-screen startup-screen--preview"
    :class="{ 'startup-screen--leaving': previewLeaving }"
    :data-animation="startupAnimation"
    role="status"
    aria-label="启动动画预览"
  >
    <div class="startup-content">
      <div class="startup-mark" aria-hidden="true">
        <img class="startup-logo" :src="logoUrl" alt="" />
        <span class="startup-bars"><i v-for="index in 7" :key="index" /></span>
        <span class="startup-tiles"><i v-for="index in 9" :key="index" /></span>
        <i class="startup-caret" />
        <span class="startup-track"><i /></span>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.settings-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 45%);
}
.settings-overlay.embedded { position: relative; inset: auto; z-index: auto; display: flex; flex: 1; min-height: 0; background: transparent; }
.settings-panel {
  display: flex;
  flex-direction: column;
  width: 900px;
  height: 700px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  padding: 18px 20px 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.settings-panel.embedded { width: 100%; height: 100%; max-width: none; max-height: none; border: 0; border-radius: 0; box-shadow: none; padding: 10px 12px; }
.settings-panel.embedded .settings-tabs { overflow-x: auto; }
.settings-panel.embedded .settings-tabs button { flex: none; padding: 6px 9px; }
.settings-panel.embedded .settings-row { align-items: stretch; flex-direction: column; gap: 6px; }
.settings-panel.embedded .settings-label { width: auto; }
.settings-head {
  display: flex;
  align-items: center;
  flex: none;
}
.settings-head h2 {
  flex: 1;
  margin: 0;
  color: var(--ink);
  font-size: 15px;
  font-weight: 600;
}
.settings-close {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-control);
  color: var(--ink3);
  font-size: 18px;
  line-height: 1;
}
.settings-close:hover {
  background: var(--hover);
  color: var(--ink);
}
.settings-tabs {
  display: flex;
  flex: none;
  gap: 4px;
  margin-top: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-soft);
}
.settings-tabs button {
  padding: 6px 12px;
  border-radius: var(--radius-control);
  color: var(--ink3);
  font-size: 12px;
}
.settings-tabs button:hover { background: var(--hover); color: var(--ink); }
.settings-tabs button.active { background: var(--sunken); color: var(--ink); font-weight: 600; }
.settings-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-top: 10px;
}
.settings-card {
  margin-bottom: 12px;
  padding: 10px 14px 8px;
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  background: var(--sunken);
}
.settings-card h3 {
  margin: 2px 0 6px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}
.settings-sublabel {
  margin: 6px 0 2px;
  color: var(--ink3);
  font-size: 12px;
}
.agent-sublabel { padding: 6px 0; }
.settings-row {
  display: flex;
  align-items: center;
  padding: 6px 0;
}
.settings-label {
  flex: none;
  width: 88px;
  color: var(--ink2);
  font-size: 13px;
}
.settings-inline {
  display: flex;
  flex: 1;
  gap: 6px;
  min-width: 0;
}
.settings-field,
.settings-select {
  flex: 1;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--raised);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: 13px;
}
.settings-profile-picker {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
}
.settings-profile-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding: 8px 12px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--duration-fast), background var(--duration-fast);
}
.settings-profile-trigger:hover,
.settings-profile-trigger[aria-expanded='true'] {
  border-color: var(--ink3);
  background: var(--raised);
}
.settings-profile-trigger-label,
.settings-profile-option-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.settings-profile-trigger-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.settings-profile-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}
.settings-profile-dot.placeholder { background: transparent; }
.settings-profile-chevron {
  flex: none;
  width: 7px;
  height: 7px;
  margin: -3px 2px 0 12px;
  border-right: 1.5px solid var(--ink3);
  border-bottom: 1.5px solid var(--ink3);
  transform: rotate(45deg);
  transition: transform var(--duration-fast);
}
.settings-profile-chevron.open { margin-top: 4px; transform: rotate(225deg); }
.settings-profile-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  width: 100%;
  max-height: 260px;
  padding: 5px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.settings-profile-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 34px;
  padding: 7px 9px;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  font-family: var(--font-ui);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.settings-profile-option:hover { background: var(--hover); color: var(--ink); }
.settings-profile-option.selected { background: var(--sunken); color: var(--ink); }
.settings-profile-current { flex: none; color: var(--ink3); font-size: 11px; }
.settings-field:focus,
.settings-select:focus {
  border-color: var(--ink3);
}
.settings-area {
  display: block;
  width: 100%;
  min-height: 64px;
  max-height: 220px;
  padding: 10px 14px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  outline: none;
  resize: vertical;
  background: var(--raised);
  color: var(--body);
  font-family: var(--font-ui);
  font-size: 13px;
  line-height: 1.5;
}
.settings-area:focus {
  border-color: var(--ink3);
}
.settings-action,
.settings-toggle {
  flex: none;
  padding: 6px 12px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink2);
  font-size: 12.5px;
}
.settings-action:hover,
.settings-toggle:hover {
  background: var(--hover);
  color: var(--ink);
}
.settings-action.danger {
  border-color: var(--danger);
  color: var(--danger);
}
.settings-action:disabled {
  opacity: 0.45;
  cursor: default;
}
.settings-avatar-preview {
  flex: none;
  width: 38px;
  height: 38px;
  border: 1px solid var(--line-soft);
  border-radius: 50%;
  object-fit: cover;
}
.settings-avatar-input {
  display: none;
}
.settings-switch-row {
  display: flex;
  align-items: center;
  padding: 4px 0;
  color: var(--ink2);
  font-size: 13px;
  cursor: pointer;
}
.settings-switch-row span {
  flex: 1;
}
/* 中性开关：轨道走 ink，滑块取反色（与 Flutter 一致，刻意不用琥珀） */
.switch {
  appearance: none;
  position: relative;
  flex: none;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  background: var(--line);
  cursor: pointer;
  transition: background var(--duration-fast);
}
.switch::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--ink2);
  transition: transform var(--duration-fast), background var(--duration-fast);
}
.switch:checked {
  background: var(--ink);
}
.switch:checked::after {
  background: var(--surface);
  transform: translateX(14px);
}
.settings-foot {
  display: flex;
  flex: none;
  justify-content: flex-end;
  padding-top: 10px;
  border-top: 1px solid var(--line-soft);
}
.settings-save {
  padding: 8px 22px;
  border-radius: var(--radius-control);
  background: var(--ok);
  color: var(--surface);
  font-size: 13px;
  font-weight: 600;
}
.settings-save:hover {
  background: var(--done);
}
.browser-hint {
  margin: 2px 0 6px;
  line-height: 1.6;
}
.browser-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink2);
  font-size: 13px;
}
.browser-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ink3);
}
.browser-state.running {
  color: var(--ok);
}
.browser-state.running .browser-dot {
  background: var(--ok);
}
.browser-meta {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.browser-error {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-control);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}
</style>
