<script setup lang="ts">
/**
 * 模型选择浮层：Flutter `ModelPickerPanel` + `ModelPickerController` 的移植。
 *
 * 配置 Chip 行（切换激活配置 / ＋新增配置打开设置）+ 模型列表（在线拉取，
 * 5 分钟缓存，支持刷新）。切换配置与选择模型都即时落盘（下一次发送生效）。
 * 键盘 ↑/↓/Enter/Esc 由 MenuApp 在主输入框接管（同命令面板），
 * 组件经 defineExpose 暴露 move/confirm。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { ApiProfile, AppSettings } from '@shared/types'
import { toPlain } from '@shared/plain'

const emit = defineEmits<{ close: []; 'open-settings': [] }>()

const settings = ref<AppSettings | null>(null)
const models = ref<string[]>([])
const selectedIndex = ref(0)
const loading = ref(false)
const error = ref<string | null>(null)
const list = ref<HTMLElement | null>(null)

const activeProfile = computed<ApiProfile | null>(() => {
  const current = settings.value
  if (!current) return null
  return (
    current.profiles.find((item) => item.id === current.activeProfileId) ??
    current.profiles[0] ??
    null
  )
})

const currentModel = computed(() => activeProfile.value?.model.trim() ?? '')

/**
 * IPC 参数必须是普通数据：Vue 的 reactive/ref 是 Proxy，
 * 跨 contextBridge 会抛「An object could not be cloned」。
 */

/** 结果缓存：同一协议 + 端点 + Key 在 5 分钟内复用 */
const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { at: number; models: string[] }>()
let fetchToken = 0

function profileKey(profile: ApiProfile): string {
  return `${profile.protocol}|${profile.baseUrl}|${profile.apiKey}`
}

/** 当前模型不在列表（自定义模型名）时插到首位，保证打勾项可见。 */
function applyModels(result: string[]): void {
  const model = currentModel.value
  models.value =
    model && !result.includes(model) ? [model, ...result] : result
  selectedIndex.value = 0
}

async function load(useCache: boolean): Promise<void> {
  const profile = activeProfile.value
  if (!profile) return
  const key = profileKey(profile)
  const cached = cache.get(key)
  if (useCache && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    applyModels(cached.models)
    return
  }
  const token = ++fetchToken
  loading.value = true
  error.value = null
  try {
    const result = await window.parallax.models.list(toPlain(profile))
    if (token !== fetchToken) return
    cache.set(key, { at: Date.now(), models: result })
    applyModels(result)
  } catch (failure) {
    if (token !== fetchToken) return
    models.value = []
    error.value = `模型列表拉取失败：${failure instanceof Error ? failure.message : String(failure)}`
  } finally {
    if (token === fetchToken) loading.value = false
  }
}

async function persist(next: AppSettings): Promise<void> {
  settings.value = await window.parallax.saveSettings(toPlain(next))
}

/** 切换激活配置：立即落盘并重拉该配置的模型列表。 */
async function switchProfile(id: string): Promise<void> {
  const current = settings.value
  if (!current || id === current.activeProfileId) return
  try {
    await persist({ ...current, activeProfileId: id })
  } catch (failure) {
    // 落盘失败时保持原配置高亮，并把原因显示在列表区
    error.value = `切换配置失败：${failure instanceof Error ? failure.message : String(failure)}`
    return
  }
  error.value = null
  await load(true)
}

/** 确认选中模型：写回激活配置并关闭浮层。 */
async function confirm(): Promise<void> {
  const model = models.value[selectedIndex.value]
  const current = settings.value
  const profile = activeProfile.value
  if (!model || !current || !profile || model === profile.model) {
    emit('close')
    return
  }
  await persist({
    ...current,
    profiles: current.profiles.map((item) =>
      item.id === profile.id ? { ...item, model } : item,
    ),
  })
  emit('close')
}

/** ↑↓ 循环移动（由 MenuApp 键盘接管调用）。 */
function move(delta: number): void {
  const count = models.value.length
  if (!count) return
  selectedIndex.value = (selectedIndex.value + delta + count) % count
}

watch(selectedIndex, async (index) => {
  await nextTick()
  const el = list.value
  const row = el?.children[index] as HTMLElement | undefined
  if (!el || !row) return
  if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop
  else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight) {
    el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight
  }
})

defineExpose({ move, confirm, loading })

onMounted(async () => {
  settings.value = await window.parallax.getSettings()
  await load(true)
})
</script>

<template>
  <div class="model-picker" @keydown.esc.stop.prevent="emit('close')">
    <div class="mp-chips">
      <button
        v-for="profile in settings?.profiles ?? []"
        :key="profile.id"
        type="button"
        class="mp-chip"
        :class="{ active: profile.id === settings?.activeProfileId }"
        :title="profile.name"
        @click="switchProfile(profile.id)"
      >
        {{ profile.name.trim() || '未命名配置' }}
      </button>
      <button type="button" class="mp-chip" title="新增配置（打开设置）" @click="emit('open-settings')">
        ＋新增配置
      </button>
    </div>
    <div class="mp-head">
      <span>{{ loading ? '获取模型列表…' : `模型（${models.length}）` }}</span>
      <i v-if="loading" class="spinner" />
      <button v-else type="button" class="mp-refresh" title="重新拉取" @click="load(false)">⟳</button>
    </div>
    <p v-if="error" class="mp-error">{{ error }}</p>
    <div v-if="models.length" ref="list" class="mp-list">
      <button
        v-for="(model, index) in models"
        :key="model"
        type="button"
        class="mp-row"
        :class="{ selected: index === selectedIndex }"
        @click="selectedIndex = index; void confirm()"
      >
        <span class="mp-name">{{ model }}</span>
        <em v-if="model === currentModel">✓</em>
      </button>
    </div>
    <p v-else-if="!loading && !error" class="mp-empty">未获取到模型，可到设置中填写模型名</p>
    <p class="mp-hint">切换与修改在下一次发送时生效</p>
  </div>
</template>

<style scoped>
.model-picker {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  width: 360px;
  max-width: calc(100vw - 80px);
  max-height: 320px;
  overflow: hidden;
  padding: 0 12px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-window);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.mp-chips {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 10px 2px 0;
}
.mp-chip {
  flex: none;
  max-width: 140px;
  overflow: hidden;
  padding: 4px 10px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-control);
  background: var(--sunken);
  color: var(--ink2);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.mp-chip:hover {
  background: var(--raised);
  color: var(--ink);
}
.mp-chip.active {
  border-color: var(--info);
  background: var(--info-soft);
  color: var(--ink);
}
.mp-head {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding-left: 2px;
  color: var(--ink2);
  font-size: 12px;
}
.mp-head > span {
  flex: 1;
}
.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--line);
  border-top-color: var(--ink3);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
.mp-refresh {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-control);
  color: var(--ink2);
  font-size: 15px;
}
.mp-refresh:hover {
  background: var(--hover);
  color: var(--ink);
}
.mp-error {
  margin: 0 2px 6px;
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.mp-list {
  max-height: 204px;
  overflow-y: auto;
}
.mp-row {
  display: flex;
  align-items: center;
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--radius-control);
  color: var(--ink2);
  font-size: 13.5px;
  text-align: left;
}
.mp-row.selected,
.mp-row:hover {
  background: var(--hover);
  color: var(--ink);
}
.mp-row.selected .mp-name {
  font-weight: 600;
}
.mp-name {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.mp-row em {
  flex: none;
  margin-left: 6px;
  color: var(--ok);
  font-size: 14px;
  font-style: normal;
}
.mp-empty {
  margin: 10px 2px;
  color: var(--ink3);
  font-size: 12.5px;
}
.mp-hint {
  margin: 8px 2px 0;
  color: var(--ink3);
  font-size: 10px;
}
</style>
