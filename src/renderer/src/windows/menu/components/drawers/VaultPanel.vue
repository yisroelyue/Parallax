<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { VaultEntry, VaultStatus } from '@shared/types'
import { toPlain } from '@shared/plain'
import { IPC } from '@shared/channels'
import { IconKey, IconLock, IconPlus, IconSearch, IconCopy, IconPencil, IconTrash, IconCheck, IconShieldLock } from '@tabler/icons-vue'
import { showToast } from '@renderer/services/toast'

const props = withDefaults(defineProps<{ lockOnUnmount?: boolean }>(), { lockOnUnmount: true })

const status = ref<VaultStatus>({ hasVault: false, unlocked: false, count: 0 })
const items = ref<VaultEntry[]>([])
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const search = ref('')
const pin = ref('')
const confirmation = ref('')
const settingUp = ref(false)
const editing = ref(false)
const original = ref<VaultEntry | null>(null)
const title = ref('')
const content = ref('')
const deleting = ref<string | null>(null)
const copied = ref<string | null>(null)
const live = ref('')
const pinInput = ref<HTMLInputElement | null>(null)
const titleInput = ref<HTMLInputElement | null>(null)
let disposed = false
let copyTimer: ReturnType<typeof setTimeout> | undefined

const validPin = computed(() => /^\d{4,6}$/.test(pin.value))
const filtered = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return items.value.filter((item) => `${item.title} ${item.content}`.toLocaleLowerCase().includes(query))
})

/** 所有异步结果在卸载后丢弃。 */
async function perform(action: () => Promise<void>): Promise<void> {
  if (busy.value || disposed) return
  busy.value = true
  error.value = ''
  try { await action() } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally { if (!disposed) busy.value = false }
}

async function refresh(): Promise<void> {
  const current = await window.parallax.vault.status()
  if (disposed) return
  status.value = current
  if (current.unlocked) {
    const values = await window.parallax.vault.list()
    if (!disposed) items.value = values
  } else items.value = []
}

async function load(): Promise<void> {
  loading.value = true
  await perform(refresh)
  if (!disposed) {
    loading.value = false
    await nextTick()
    pinInput.value?.focus()
  }
}

async function unlock(): Promise<void> {
  if (!validPin.value || (settingUp.value && pin.value !== confirmation.value)) return
  await perform(async () => {
    if (settingUp.value) await window.parallax.vault.setup(pin.value)
    else if (!await window.parallax.vault.unlock(pin.value)) {
      pin.value = ''
      throw new Error('主密码不正确，或密码库已损坏')
    }
    pin.value = confirmation.value = ''
    if (disposed) return
    settingUp.value = false
    await refresh()
    live.value = '密码本已解锁'
  })
}

function clearEditor(): void {
  editing.value = false
  original.value = null
  title.value = content.value = ''
}

async function lock(): Promise<void> {
  if (busy.value) return
  clearLockedState()
  await perform(async () => {
    const current = await window.parallax.vault.lock()
    if (!disposed) status.value = current
    live.value = '密码本已锁定'
  })
  await nextTick()
  pinInput.value?.focus()
}

/** 隐藏不重置页面，只有真正锁定时清除敏感内容。 */
function clearLockedState(): void {
  items.value = []
  status.value.unlocked = false
  search.value = ''
  deleting.value = copied.value = null
  pin.value = confirmation.value = ''
  error.value = live.value = ''
  clearTimeout(copyTimer)
  clearEditor()
}

const stopVaultLocked = window.parallax.on(IPC.vaultLocked, clearLockedState)

async function edit(item: VaultEntry | null): Promise<void> {
  original.value = item
  title.value = item?.title ?? ''
  content.value = item?.content ?? ''
  deleting.value = null
  error.value = ''
  editing.value = true
  await nextTick()
  titleInput.value?.focus()
}

async function save(): Promise<void> {
  if (!title.value.trim() || !content.value.trim()) return
  await perform(async () => {
    const draft = { title: title.value.trim(), content: content.value }
    if (original.value) await window.parallax.vault.update(toPlain({ ...original.value, ...draft }))
    else await window.parallax.vault.add(toPlain(draft))
    if (disposed) return
    clearEditor()
    await refresh()
    live.value = '密码条目已保存'
  })
}

async function copy(item: VaultEntry): Promise<void> {
  await perform(async () => {
    await window.parallax.vault.copy(item.id)
    if (disposed) return
    copied.value = item.id
    live.value = `已复制「${item.title}」的内容`
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied.value = null; live.value = '' }, 2000)
  })
}

async function remove(item: VaultEntry): Promise<void> {
  await perform(async () => {
    await window.parallax.vault.remove(item.id)
    if (disposed) return
    deleting.value = null
    await refresh()
    live.value = '条目已删除'
  })
}

onMounted(load)
onBeforeUnmount(() => {
  disposed = true
  stopVaultLocked()
  clearTimeout(copyTimer)
  items.value = []
  pin.value = confirmation.value = ''
  clearEditor()
  if (props.lockOnUnmount) {
    void window.parallax.vault.lock().catch(() => showToast('密码本锁定失败，请重新打开后锁定', 'error'))
  }
})
</script>

<template>
  <section class="vault-panel" :aria-busy="busy || loading">
    <header class="vault-head">
      <h1>密码本</h1>
      <span class="vault-meta">{{ loading ? '正在读取…' : status.hasVault ? `${status.count} 条${status.unlocked ? '' : '已加密'}` : '本地加密保存' }}</span>
      <template v-if="status.unlocked">
        <button class="icon-action" type="button" title="锁定密码本" aria-label="锁定密码本" :disabled="busy" @click="lock"><IconLock :size="16"/></button>
        <button class="icon-action" type="button" title="新增条目" aria-label="新增条目" :disabled="busy" @click="edit(null)"><IconPlus :size="16"/></button>
      </template>
    </header>
    <p v-if="error" id="vault-error" class="vault-error" role="alert">{{ error }}</p>
    <div v-if="loading" class="center-state">正在读取密码本…</div>
    <div v-else-if="!status.hasVault && !settingUp" class="center-state">
      <IconShieldLock :size="28" class="state-icon"/>
      <h2>还没有设置主密码</h2>
      <p>设置后，条目将加密保存在本地</p>
      <button class="primary" type="button" :disabled="busy || !!error" @click="settingUp = true; nextTick(() => pinInput?.focus())">设置主密码</button>
      <button v-if="error" type="button" class="secondary" @click="load">重新读取</button>
    </div>
    <form v-else-if="!status.unlocked" class="center-state" @submit.prevent="unlock">
      <IconLock :size="28" class="state-icon"/>
      <h2>{{ settingUp ? '设置主密码' : '密码本已锁定' }}</h2>
      <p>{{ settingUp ? '设置 4–6 位数字主密码' : '输入主密码解锁，解密内容只留在内存' }}</p>
      <input ref="pinInput" v-model="pin" class="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" autocomplete="off" aria-label="主密码（4–6 位数字）" :aria-invalid="!!error" aria-describedby="vault-error" :disabled="busy" @input="error = ''">
      <input v-if="settingUp" v-model="confirmation" class="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" autocomplete="off" placeholder="再次输入" aria-label="确认主密码" :disabled="busy">
      <p v-if="settingUp && confirmation && confirmation !== pin" class="vault-error">两次输入的主密码不一致</p>
      <button class="primary" type="submit" :disabled="busy || !validPin || (settingUp && confirmation !== pin)">{{ busy ? '处理中…' : settingUp ? '设置并解锁' : '解锁' }}</button>
      <button v-if="settingUp" class="secondary" type="button" :disabled="busy" @click="settingUp = false; pin = confirmation = ''">取消</button>
    </form>
    <form v-else-if="editing" class="entry-form" @submit.prevent="save">
      <h2>{{ original ? '编辑条目' : '新增条目' }}</h2>
      <label>标题<input ref="titleInput" v-model="title" required maxlength="200" :disabled="busy" autocomplete="off"></label>
      <label class="content-field">内容<textarea v-model="content" rows="5" required :disabled="busy" placeholder="输入需要保存的内容，支持多行文本" spellcheck="false" autocomplete="off"/></label>
      <div class="form-actions"><button class="secondary" type="button" :disabled="busy" @click="clearEditor">取消</button><button class="primary" type="submit" :disabled="busy || !title.trim() || !content.trim()">{{ busy ? '保存中…' : '保存' }}</button></div>
    </form>
    <template v-else>
      <label class="vault-search"><IconSearch :size="14"/><input v-model="search" type="search" placeholder="搜索标题或内容" aria-label="搜索密码条目"></label>
      <div class="vault-content">
        <div v-if="filtered.length" class="vault-card">
          <div v-for="item in filtered" :key="item.id" class="vault-row">
            <IconKey class="key-icon" :size="14" aria-hidden="true"/>
            <span class="row-title" :title="item.title">{{ item.title }}</span>
            <span class="row-body" :title="item.content">{{ item.content }}</span>
            <template v-if="deleting === item.id"><div class="delete-confirm"><span>确认删除？</span><button type="button" class="danger" :disabled="busy" @click="remove(item)">删除</button><button type="button" :disabled="busy" @click="deleting = null">取消</button></div></template>
            <template v-else>
              <span v-if="copied === item.id" class="copy-tag"><IconCheck :size="12"/>已复制</span>
              <div class="row-actions">
                <button class="icon-action" :class="{ copied: copied === item.id }" type="button" :title="copied === item.id ? '已复制' : '复制内容'" :aria-label="copied === item.id ? '已复制' : `复制${item.title}的内容`" :disabled="busy" @click="copy(item)"><component :is="copied === item.id ? IconCheck : IconCopy" :size="14"/></button>
                <button class="icon-action" type="button" title="编辑条目" :aria-label="`编辑${item.title}`" :disabled="busy" @click="edit(item)"><IconPencil :size="14"/></button>
                <button class="icon-action danger" type="button" title="删除条目" :aria-label="`删除${item.title}`" :disabled="busy" @click="deleting = item.id"><IconTrash :size="14"/></button>
              </div>
            </template>
          </div>
        </div>
        <div v-else class="center-state">
          <component :is="items.length ? IconSearch : IconKey" :size="28" class="state-icon"/>
          <h2>{{ items.length ? '没有匹配的条目' : '密码本还是空的' }}</h2>
          <p>{{ items.length ? '换个关键词，或清空搜索看全部条目' : '点右上角 + 新增一条' }}</p>
        </div>
      </div>
    </template>
    <span class="sr-only" role="status" aria-live="polite">{{ live }}</span>
  </section>
</template>

<style scoped>
.vault-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; background: var(--sunken); color: var(--ink); font-family: var(--font-ui); }
.vault-head { display: flex; align-items: center; gap: 8px; flex: none; padding: 18px 20px 12px; }
h1 { margin: 0; font-size: 15px; font-weight: 600; }
h2 { margin: 0; font-size: 14px; font-weight: 600; }
.vault-meta { flex: 1; color: var(--ink2); font-size: 11.5px; }
button { cursor: pointer; }
button:disabled { cursor: default; opacity: .45; }
.icon-action { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 26px; height: 28px; border-radius: var(--radius-tag); color: var(--ink2); }
.icon-action:hover { background: var(--surface); color: var(--ink); }
.danger:hover { color: var(--danger); }
button:focus-visible { outline: 2px solid var(--ink2); outline-offset: 2px; }
input:focus, textarea:focus { outline: none; }
.vault-search { display: flex; align-items: center; flex: none; gap: 8px; margin: 0 20px 14px; padding: 0 10px; height: 34px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--panel-card-bg); color: var(--ink2); }
.vault-search input { width: 100%; min-width: 0; border: 0; background: none; color: var(--ink); font: 12px var(--font-ui); }
.vault-content { flex: 1; min-height: 0; overflow-y: auto; padding: 0 20px 20px; }
.vault-card { overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--panel-card-bg); }
.vault-row { position: relative; display: flex; align-items: center; gap: 8px; min-height: 46px; padding: 0 10px; }
.vault-row + .vault-row { border-top: 1px solid var(--line-soft); }
.key-icon { flex: none; opacity: .5; }
.row-title { flex: 0 0 118px; font-size: 12px; }
.row-body { flex: 1; min-width: 0; color: var(--ink2); font-size: 11.5px; }
.row-title, .row-body { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.row-actions { display: flex; flex: 0 0 84px; gap: 2px; opacity: 0; transition: opacity var(--duration-fast) var(--ease-standard); }
.vault-row:hover .row-actions, .vault-row:focus-within .row-actions { opacity: 1; }
.copy-tag { position: absolute; right: 100px; display: flex; align-items: center; gap: 3px; padding: 3px 6px; background: var(--panel-card-bg); border-radius: var(--radius-tag); color: var(--ok); font-size: 11px; }
.icon-action.copied { color: var(--ok); }
.delete-confirm { position: absolute; inset: 0; display: flex; align-items: center; justify-content: flex-end; gap: 12px; padding: 0 12px; background: var(--panel-card-bg); font-size: 12px; }
.delete-confirm button { padding: 6px; }
.center-state { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 14px; min-height: 260px; padding: 32px 20px; text-align: center; }
.vault-content > .center-state { height: 100%; box-sizing: border-box; }
.state-icon { color: var(--ink3); }
.center-state p { margin: 0; color: var(--ink2); font-size: 12px; }
.center-state .state-foot { margin-top: 8px; font-size: 11px; }
.primary, .secondary { padding: 8px 16px; border-radius: var(--radius-control); font-size: 12px; }
.primary { background: var(--ok); color: var(--user-avatar-foreground); }
.secondary { color: var(--ink2); background: var(--panel-card-bg); }
.pin { box-sizing: border-box; width: 180px; padding: 10px; text-align: center; letter-spacing: 6px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--panel-card-bg); color: var(--ink); font: 16px var(--font-ui); }
.pin[aria-invalid='true'] { border-color: var(--danger); }
.vault-error, .center-state .vault-error { margin: 0; padding: 4px 20px; color: var(--danger); font-size: 11.5px; overflow-wrap: anywhere; }
.entry-form { display: flex; flex: 1; flex-direction: column; gap: 18px; min-height: 0; overflow: auto; padding: 16px 20px; }
.entry-form label { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--ink2); }
.entry-form input, .entry-form textarea { box-sizing: border-box; width: 100%; padding: 10px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--panel-card-bg); color: var(--ink); font: 13px var(--font-ui); }
.entry-form textarea { resize: vertical; }
.entry-form input:focus, .entry-form textarea:focus { border-color: var(--ink2); }
.entry-form .content-field { flex: none; }
.content-field textarea { height: 140px; min-height: 100px; }
.form-actions { display: flex; justify-content: flex-end; gap: 8px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (pointer: coarse) { .row-actions { opacity: 1; } }
@media (max-width: 420px) { .row-title { flex-basis: 82px; } .vault-content { padding-inline: 12px; } }
@media (prefers-reduced-motion: reduce) { .row-actions { transition: none; } }
</style>
