<script setup lang="ts">
/** 联系人列表：Agent 与所有 Bot；状态与预览来自会话摘要。 */
import { computed, ref, watch } from 'vue'
import type { BotCard } from '@shared/bot-protocol'
import type { SessionEntity, SessionSummary } from '@shared/session'
import { entityKey } from '@shared/session'
import { IconGripVertical, IconPlus, IconSearch } from '@tabler/icons-vue'
import parallaxIcon from '@assets/logo.svg'

const props = defineProps<{
  bots: BotCard[]
  sessions: SessionSummary[]
  activeEntityKey: string
  order: string[]
  sortDisabled: boolean
}>()

const emit = defineEmits<{
  select: [entity: SessionEntity]
  botInfo: [bot: BotCard]
  create: []
  reorder: [order: string[]]
}>()

const searchQuery = ref('')
const searchText = computed(() => searchQuery.value.trim().toLocaleLowerCase())
type Contact = { key: string; entity: SessionEntity; bot?: BotCard }
const contacts = computed<Contact[]>(() => {
  const items: Contact[] = [
    { key: 'agent', entity: { kind: 'agent' } },
    ...props.bots.map(bot => ({ bot, key: entityKey({ kind: 'bot', id: bot.id }),
      entity: { kind: 'bot' as const, id: bot.id } })),
  ]
  const positions = new Map(props.order.map((key, index) => [key, index]))
  return items.sort((a, b) => (positions.get(a.key) ?? Infinity) - (positions.get(b.key) ?? Infinity))
})
const visibleContacts = computed(() => contacts.value.filter(({ bot }) => !searchText.value
  || (bot ? [bot.name, bot.tag, bot.description] : ['agent 主对话 处理对话与任务'])
    .some(text => text.toLocaleLowerCase().includes(searchText.value))))
const canSort = computed(() => !props.sortDisabled && !searchText.value && contacts.value.length > 1)
const dragKey = ref<string | null>(null)
const dropTarget = ref<{ key: string; after: boolean } | null>(null)
let suppressClickUntil = 0

function endDrag(): void {
  if (dragKey.value) suppressClickUntil = Date.now() + 200
  dragKey.value = null
  dropTarget.value = null
}

watch([searchText, () => props.sortDisabled, () => props.bots], endDrag)

function startDrag(event: DragEvent, key: string): void {
  if (!canSort.value || !event.dataTransfer) {
    event.preventDefault()
    return
  }
  dragKey.value = key
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-parallax-contact', key)
  const row = (event.currentTarget as HTMLElement).closest('li')
  if (row) event.dataTransfer.setDragImage(row, 24, row.clientHeight / 2)
}

function dragOver(event: DragEvent, key: string): void {
  if (!canSort.value || !dragKey.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dropTarget.value = key === dragKey.value ? null : { key, after: event.clientY > rect.top + rect.height / 2 }
}

function dropContact(event: DragEvent, key: string): void {
  if (!dragKey.value) return
  event.preventDefault()
  dragOver(event, key)
  if (canSort.value && dropTarget.value) {
    const { key, after } = dropTarget.value
    const next = contacts.value.map(item => item.key).filter(key => key !== dragKey.value)
    const index = next.indexOf(key)
    if (index >= 0) {
      next.splice(index + (after ? 1 : 0), 0, dragKey.value)
      if (next.some((key, index) => key !== contacts.value[index]?.key)) emit('reorder', next)
    }
  }
  endDrag()
}

/** 拖拽结束不触发行点击，避免误切会话。 */
function selectContact(contact: Contact): void {
  if (!dragKey.value && Date.now() >= suppressClickUntil) emit('select', contact.entity)
}

type ContactStatus = 'resting' | 'working' | 'waiting'
const statusLabels: Record<ContactStatus, string> = {
  resting: '休息中',
  working: '干活ing',
  waiting: '等待回复',
}

function summaryOf(key: string): SessionSummary | undefined {
  return props.sessions.find((item) => entityKey(item.entity) === key)
}

/** 没有摘要（还没聊过）按休息中显示。 */
function statusOf(key: string): ContactStatus {
  const status = summaryOf(key)?.status
  if (status === 'running') return 'working'
  if (status === 'waiting_user') return 'waiting'
  return 'resting'
}

function previewOf(key: string, fallback: string): string {
  return summaryOf(key)?.lastMessagePreview || fallback
}

function isCurrent(key: string): boolean {
  return props.activeEntityKey === key
}

</script>

<template>
  <section class="panel-surface contact-panel" aria-label="联系人">
    <header class="contact-heading">
      <span class="contact-search-wrap">
        <IconSearch class="contact-search-icon" :size="15" :stroke-width="1.8" aria-hidden="true"/>
        <input v-model="searchQuery" class="contact-search" type="search" placeholder="搜索联系人"
               aria-label="搜索联系人" spellcheck="false"/>
      </span>
      <button class="contact-create" type="button" title="创建联系人" aria-label="创建联系人"
              @click="emit('create')">
        <IconPlus :size="18" :stroke-width="1.8" aria-hidden="true"/>
      </button>
    </header>
    <ul class="contact-list" @dragend="endDrag" @selectstart.prevent @copy.prevent @cut.prevent>
      <li v-for="contact in visibleContacts" :key="contact.key" class="contact-row"
          :class="{ 'is-current': isCurrent(contact.key), 'is-dragging': dragKey === contact.key,
            'drop-before': dropTarget?.key === contact.key && !dropTarget.after,
            'drop-after': dropTarget?.key === contact.key && dropTarget.after }"
          role="button" tabindex="0" :aria-current="isCurrent(contact.key)"
          @click="selectContact(contact)" @keydown.enter.self.prevent="selectContact(contact)"
          @dragover="dragOver($event, contact.key)" @drop.stop="dropContact($event, contact.key)">
        <button v-if="contact.bot" class="contact-avatar contact-bot-avatar" type="button"
                :style="contact.bot.avatarBg ? { background: contact.bot.avatarBg } : undefined"
                :aria-label="`查看 ${contact.bot.name} 的详情`" :title="`查看 ${contact.bot.name} 的详情`"
                @click.stop="emit('botInfo', contact.bot)" @keydown.enter.stop>
          <img :src="contact.bot.avatar" alt="" draggable="false"/>
        </button>
        <span v-else class="contact-avatar agent-avatar"><img class="parallax-logo" :src="parallaxIcon" alt="" draggable="false"/></span>
        <span class="contact-copy">
          <span class="contact-identity">
            <span class="contact-name">{{ contact.bot?.name ?? 'Agent' }}</span>
            <span class="contact-tag">{{ contact.bot?.tag ?? '助手' }}</span>
            <span v-if="statusOf(contact.key) !== 'resting'" class="contact-status"
                  :class="'is-' + statusOf(contact.key)" role="img"
                  :aria-label="statusLabels[statusOf(contact.key)]" :title="statusLabels[statusOf(contact.key)]"/>
          </span>
          <span class="contact-preview">{{ previewOf(contact.key, contact.bot?.description || '处理对话与任务') }}</span>
        </span>
        <span class="contact-drag-handle" role="button" :tabindex="canSort ? 0 : -1"
                :draggable="canSort" :aria-disabled="!canSort"
                :aria-label="`拖动调整 ${contact.bot?.name ?? 'Agent'} 的顺序`"
                :title="searchText ? '清空搜索后可调整顺序' : sortDisabled ? '暂时无法调整顺序' : '拖动调整顺序'"
                @click.stop @keydown.enter.stop @dragstart.stop="startDrag($event, contact.key)">
          <IconGripVertical :size="16" :stroke-width="1.8" aria-hidden="true"/>
        </span>
      </li>
    </ul>
    <p v-if="!visibleContacts.length" class="contact-empty">没有匹配的联系人</p>
  </section>
</template>

<style scoped>
.contact-panel { padding: 0; }
.contact-heading { display: flex; align-items: center; min-height: 48px; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--agent-rule); }
.contact-search-wrap { position: relative; flex: 1; min-width: 0; }
.contact-search-icon { position: absolute; top: 50%; left: 10px; color: var(--agent-faint); pointer-events: none; transform: translateY(-50%); }
.contact-search { box-sizing: border-box; width: 100%; min-width: 0; height: 30px; padding: 0 9px 0 32px; border: 1px solid var(--agent-rule); border-radius: var(--radius-card); outline: none; background: var(--agent-surface); color: var(--agent-ink); font-size: 12px; }
.contact-search::placeholder { color: var(--agent-faint); }
.contact-search:focus { border-color: var(--accent); }
.contact-create { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: var(--radius-card); color: var(--agent-muted); cursor: pointer; }
.contact-create:hover { background: var(--agent-surface); color: var(--agent-ink); }
.contact-list { display: grid; align-content: start; gap: 2px; margin: 0; padding: 8px; list-style: none; user-select: none; -webkit-user-select: none; }
.contact-empty { margin: 8px 16px; color: var(--agent-muted); font-size: 11px; }
.contact-row { position: relative; display: flex; align-items: center; min-width: 0; min-height: 64px; gap: 10px; padding: 8px; border-radius: var(--radius-card); cursor: pointer; }
.contact-row:hover { border-radius: 0; background: var(--hover); }
.contact-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.contact-row::after { position: absolute; right: 8px; bottom: 0; left: 54px; height: 1px; background: var(--agent-rule); content: ''; }
.contact-row.is-current { border-radius: 0; background: var(--contact-selected-bg); }
.contact-row.is-current::after { display: none; }
.contact-row.is-current .contact-copy * { color: var(--check-ink); }
.contact-row.is-current .contact-tag { background: color-mix(in srgb, var(--accent-ink) 25%, transparent); }
.contact-drag-handle { display: grid; place-items: center; flex: none; width: 20px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-control); background: none; color: var(--agent-muted); opacity: 0; cursor: grab; }
.contact-row:hover .contact-drag-handle, .contact-row:focus-within .contact-drag-handle { opacity: 1; }
.contact-drag-handle[aria-disabled="true"] { opacity: 0; cursor: default; }
.contact-drag-handle :deep(svg) { pointer-events: none; }
.contact-drag-handle:focus-visible { opacity: 1; outline: 2px solid var(--accent); }
.contact-drag-handle:active { cursor: grabbing; }
.contact-row.is-dragging { opacity: 0.4; }
.contact-row.drop-before::before, .contact-row.drop-after::before { position: absolute; z-index: 1; right: 0; left: 0; height: 2px; background: var(--ok); content: ''; pointer-events: none; }
.contact-row.drop-before::before { top: -2px; }
.contact-row.drop-after::before { bottom: -2px; }
.contact-avatar { display: grid; place-items: center; flex: none; width: 36px; height: 36px; overflow: hidden; border-radius: var(--radius-avatar); background: var(--agent-raised); }
.contact-avatar img { display: block; width: 100%; height: 100%; padding: 0; object-fit: cover; }
.contact-avatar.agent-avatar { background: var(--agent-avatar-bg); }
.contact-avatar.agent-avatar img { padding: 7px; }
.contact-bot-avatar { padding: 0; border: 0; cursor: pointer; }
.contact-bot-avatar:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.contact-copy { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 4px; }
.contact-identity { display: flex; align-items: center; min-width: 0; gap: 4px; }
.contact-name { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--agent-ink); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.contact-tag { flex: none; padding: 3px 5px; border-radius: var(--radius-tag); background: var(--agent-raised); color: var(--agent-muted); font-size: 10px; line-height: 1.2; white-space: nowrap; }
.contact-status { display: inline-block; flex: none; width: 7px; height: 7px; margin-left: auto; border-radius: 50%; background: var(--contact-status-color); }
.contact-status.is-working { --contact-status-color: var(--ok); }
.contact-status.is-waiting { --contact-status-color: var(--run); }
.contact-preview { overflow: hidden; color: var(--agent-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
</style>
