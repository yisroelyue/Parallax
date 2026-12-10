<script setup lang="ts">
/** Bot 信息弹窗：右侧 Bot 列表与对话任务卡共用，旧任务缺少定义时展示已保存的身份。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { BotCard } from '@shared/bot-protocol'
import { IconX } from '@tabler/icons-vue'
import { showToast } from '../../../services/toast'
import BotRulesDialog from './BotRulesDialog.vue'

const props = defineProps<{ bot?: BotCard; fallbackName?: string; fallbackId?: string }>()
const emit = defineEmits<{
  close: []
  /** 使用该 Bot：宿主把输入目标切到它（等同手输 @Bot），随后弹窗关闭 */
  use: [bot: BotCard]
  deleted: []
}>()

const name = computed(() => props.bot?.name || props.fallbackName || props.fallbackId || 'Bot')
const dialogClose = ref<HTMLButtonElement | null>(null)
const showRules = ref(false)
const confirmDelete = ref(false)
const deleting = ref(false)
const deleteError = ref('')
let previousFocus: HTMLElement | null = null

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialogClose.value?.focus()
})
onBeforeUnmount(() => previousFocus?.focus())

async function closeRules(): Promise<void> {
  showRules.value = false
  await nextTick()
  dialogClose.value?.focus()
}

/** 使用 Bot：交给宿主切换输入目标（加载失败的 Bot 不渲染该按钮，这里不再重复拦截）。 */
function useBot(): void {
  if (!props.bot) return
  emit('use', props.bot)
  emit('close')
}

async function deleteBot(): Promise<void> {
  if (!props.bot || props.bot.source !== 'user' || deleting.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await window.parallax.bots.delete(props.bot.id)
    showToast(`已删除 ${props.bot.name}`)
    emit('deleted')
    emit('close')
  } catch (error) {
    deleteError.value = error instanceof Error ? error.message : String(error)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="!showRules" class="bot-info-overlay" @click.self="emit('close')" @keydown.esc.stop.prevent="emit('close')">
      <section class="bot-info-panel" role="dialog" aria-modal="true" :aria-label="`${name} 的信息`">
        <header class="bot-info-head">
          <img v-if="bot" class="bot-info-avatar" :src="bot.avatar" alt=""
               :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"/>
          <span v-else class="bot-info-avatar bot-info-fallback" aria-hidden="true">{{ name.slice(0, 2) }}</span>
          <div class="bot-info-title">
            <h2>{{ name }}</h2>
            <div class="bot-info-meta">
              <span v-if="bot" class="bot-info-tag">{{ bot.tag }}</span>
              <span v-if="bot" class="bot-info-source">{{ bot.source === 'builtin' ? '内置 Bot' : '自定义 Bot' }}</span>
            </div>
          </div>
          <button ref="dialogClose" class="bot-info-close" type="button" aria-label="关闭 Bot 信息" @click="emit('close')">
            <IconX :size="18" :stroke-width="1.8" aria-hidden="true"/>
          </button>
        </header>

        <p v-if="bot?.description" class="bot-info-description">{{ bot.description }}</p>
        <p v-else-if="!bot" class="bot-info-description">这个 Bot 已不在当前列表中，无法显示最新定义。</p>

        <div class="bot-info-section">
          <h3>标识</h3>
          <span class="bot-info-id">{{ bot?.id || fallbackId || '未知' }}</span>
        </div>
        <div v-if="bot" class="bot-info-section">
          <h3>可用工具</h3>
          <div v-if="bot.tools.length" class="bot-info-tools">
            <span v-for="tool in bot.tools" :key="tool">{{ tool }}</span>
          </div>
          <p v-else class="bot-info-empty">未列出工具</p>
        </div>
        <div v-if="confirmDelete" class="bot-info-confirm" role="alert">
          <p>确定删除 {{ name }}？其定义、规范和 data 目录都会删除，无法恢复。</p>
          <p v-if="deleteError" class="bot-info-error">{{ deleteError }}</p>
          <button type="button" class="bot-info-danger" :disabled="deleting" @click="deleteBot">{{ deleting ? '正在删除…' : '确认删除' }}</button>
          <button type="button" :disabled="deleting" @click="confirmDelete = false; deleteError = ''">取消</button>
        </div>
        <footer v-if="bot" class="bot-info-actions">
          <button v-if="bot.source === 'user' && !confirmDelete" type="button" class="bot-info-delete" @click="confirmDelete = true">删除 Bot</button>
          <template v-if="bot.tag !== '加载失败'">
            <button type="button" @click="showRules = true">查看与编辑规范</button>
            <button type="button" class="bot-info-use" @click="useBot">使用 Bot</button>
          </template>
        </footer>
      </section>
    </div>
  </Teleport>
  <BotRulesDialog v-if="showRules && bot" :bot="bot" @close="closeRules"/>
</template>

<style scoped>
.bot-info-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: grid;
  place-items: center;
  /* safe：万一弹窗仍高出视口，退化为贴顶对齐而不是把标题栏裁出视口 */
  align-items: safe center;
  padding: 20px;
  background: var(--dialog-overlay);
}
.bot-info-panel {
  box-sizing: border-box;
  /* 尺寸用视口单位：grid 居中容器里 min(px, 100%) 的百分比会退化成 auto，内容多时上限失效；
     calc 里的 40px 对应 overlay 上下/左右各 20px 的 padding */
  width: min(460px, calc(100vw - 40px));
  max-height: min(620px, calc(100vh - 40px));
  overflow: auto;
  padding: 22px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.bot-info-head { display: flex; align-items: center; gap: 13px; }
.bot-info-avatar { flex: none; box-sizing: border-box; width: 52px; height: 52px; padding: 0; border-radius: 50%; object-fit: cover; }
.bot-info-fallback { display: grid; place-items: center; padding: 0; background: var(--surface); color: var(--ink2); font-size: 14px; }
.bot-info-title { flex: 1; min-width: 0; }
.bot-info-title h2 { overflow: hidden; margin: 0; color: var(--heading); font-size: 18px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.bot-info-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 5px; }
.bot-info-tag { padding: 1px 3px; border-radius: var(--radius-tag); background: var(--info-soft); color: var(--info); font-size: 10px; text-align: center; }
.bot-info-source { color: var(--ink2); font-size: 11px; }
.bot-info-close { display: grid; flex: none; place-items: center; width: 30px; height: 30px; align-self: flex-start; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); cursor: pointer; }
.bot-info-close:hover { background: var(--hover); color: var(--ink); }
.bot-info-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.bot-info-description { margin: 20px 0 0; color: var(--body); font-size: 13px; line-height: 1.65; white-space: pre-wrap; }
.bot-info-section { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--line-soft); }
.bot-info-section h3 { margin: 0 0 9px; color: var(--ink2); font-size: 11px; font-weight: 600; }
.bot-info-id { display: inline-block; padding: 4px 7px; border-radius: var(--radius-tag); background: var(--info-soft); color: var(--info); font: 11px var(--font-code); overflow-wrap: anywhere; }
.bot-info-tools { display: flex; flex-wrap: wrap; gap: 6px; }
.bot-info-tools span { padding: 4px 7px; border-radius: var(--radius-control); background: var(--surface); color: var(--ink2); font: 11px var(--font-code); overflow-wrap: anywhere; }
.bot-info-empty { margin: 0; color: var(--ink3); font-size: 12px; }
.bot-info-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--line-soft); }
.bot-info-actions button { padding: 6px 10px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--surface); color: var(--ink); font-size: 11px; cursor: pointer; }
.bot-info-actions button:hover { background: var(--hover); }
.bot-info-actions button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* 蓝色主按钮：nav-active 的蓝底白字配对（两套主题同值），hover 提亮且保持蓝底（压过通用 hover 规则） */
.bot-info-actions button.bot-info-use {
  border-color: transparent;
  background: var(--nav-active-bg);
  color: var(--nav-active-fg);
  font-weight: 600;
}
.bot-info-actions button.bot-info-use:hover { background: var(--nav-active-bg); filter: brightness(1.08); }
.bot-info-actions .bot-info-delete { margin-right: auto; color: var(--danger); }
.bot-info-confirm { margin-top: 18px; padding: 12px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--surface); color: var(--body); font-size: 12px; }
.bot-info-confirm p { margin: 0 0 10px; line-height: 1.5; }
.bot-info-confirm .bot-info-error { color: var(--danger); }
.bot-info-confirm button { margin-right: 8px; padding: 6px 10px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--raised); color: var(--ink); cursor: pointer; }
.bot-info-confirm .bot-info-danger { color: var(--danger); }
</style>
