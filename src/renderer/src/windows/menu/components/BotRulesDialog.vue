<script setup lang="ts">
/**
 * Bot 规范/记忆编辑弹窗。
 *
 * 数据链路：`bots.rules/saveRules/resetRules` 三个 IPC，主进程侧读写独立的规范覆盖目录。
 * 弹窗打开期间订阅 `onRulesChanged`：Agent 运行时改了同一 Bot 时，
 * 没有本地改动就静默刷新，有改动则提示「保存会覆盖」。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { BOT_RULES_MAX_CHARS, type BotCard, type BotRulesSnapshot } from '@shared/bot-protocol'

const props = defineProps<{ bot: BotCard }>()
const emit = defineEmits<{ close: [] }>()

const snapshot = ref<BotRulesSnapshot | null>(null)
const draft = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const confirmReset = ref(false)
const confirmDiscard = ref(false)
const closeButton = ref<HTMLButtonElement | null>(null)
// 占位符放进脚本常量：模板里直接写 {{ '{{…}}' }} 会让 Vue 解析器在字符串内部提前闭合插值
const TEMP_PLACEHOLDER = '{{PARALLAX_TEMP_DIR}}'

const dirty = computed(() => snapshot.value != null && draft.value !== snapshot.value.customContent)
const overLimit = computed(() => draft.value.length > BOT_RULES_MAX_CHARS)
const sourceLabel = computed(() => snapshot.value?.source === 'file' ? '已自定义' : '默认')
const updatedText = computed(() => formatTime(snapshot.value?.updatedAt))

let unsubscribe: (() => void) | undefined

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTime(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function apply(next: BotRulesSnapshot): void {
  snapshot.value = next
  draft.value = next.customContent
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    apply(await window.parallax.bots.rules(props.bot.id))
  } catch (value) {
    error.value = `规范读取失败：${errorText(value)}`
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (saving.value || loading.value || overLimit.value) return
  const content = draft.value.trim()
  if (!content) {
    error.value = '规范不能为空；要回到默认请点「恢复默认」'
    return
  }
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    apply(await window.parallax.bots.saveRules(props.bot.id, content))
    notice.value = '已保存，下一次 Bot 任务生效'
  } catch (value) {
    error.value = `保存失败：${errorText(value)}`
  } finally {
    saving.value = false
  }
}

async function reset(): Promise<void> {
  confirmReset.value = false
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    apply(await window.parallax.bots.resetRules(props.bot.id))
    notice.value = '已恢复 Bot 自带规范'
  } catch (value) {
    error.value = `恢复失败：${errorText(value)}`
  } finally {
    saving.value = false
  }
}

/** 有未保存修改时先二次确认，避免误关丢内容。 */
function requestClose(): void {
  if (dirty.value) {
    confirmDiscard.value = true
    return
  }
  emit('close')
}

onMounted(() => {
  closeButton.value?.focus()
  void load()
  unsubscribe = window.parallax.bots.onRulesChanged((next) => {
    if (next.botId !== props.bot.id) return
    if (!dirty.value) {
      apply(next)
      notice.value = next.source === 'file' ? '规范已在别处更新' : '规范已被恢复为默认内容'
    } else {
      notice.value = 'Agent 刚修改了该规范，现在保存会覆盖它的改动'
    }
  })
})

onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <Teleport to="body">
    <div class="rules-overlay" @keydown.esc.stop.prevent="requestClose" @click.self="requestClose">
      <section class="rules-panel" role="dialog" aria-modal="true" :aria-label="`${bot.name} 的规范`">
        <header class="rules-head">
          <img class="rules-avatar" :src="bot.avatar" alt="" :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"/>
          <div class="rules-title">
            <h2>{{ bot.name }}<em class="rules-tag">{{ bot.tag }}</em></h2>
            <p v-if="snapshot" class="rules-meta">
              <span class="rules-source" :class="{ custom: snapshot?.source === 'file' }">{{ sourceLabel }}</span>
              <span v-if="updatedText">最后修改 {{ updatedText }}</span>
              <span v-else>未自定义过</span>
            </p>
            <p v-if="snapshot" class="rules-path" :title="snapshot.path">{{ snapshot.path }}</p>
          </div>
          <button ref="closeButton" class="rules-close" type="button" aria-label="关闭" @click="requestClose">×</button>
        </header>

        <p v-if="loading" class="rules-hint">读取中…</p>
        <label class="rules-section-label" for="bot-default-rules">Bot 规范</label>
        <textarea id="bot-default-rules"
          :value="snapshot?.defaultContent ?? ''"
          readonly
          class="rules-field rules-default-field"
          spellcheck="false"
          aria-label="Bot 自带规范"
          placeholder="此 Bot 没有自带规范"
        />
        <label class="rules-section-label" for="bot-custom-rules">自定义规范</label>
        <textarea id="bot-custom-rules"
          v-model="draft"
          class="rules-field rules-custom-field"
          spellcheck="false"
          aria-label="自定义规范"
          placeholder="在这里写对 Bot 自带规范的补充…"
          :disabled="loading"
        />

        <p class="rules-hint">
          支持 <code>{{ TEMP_PLACEHOLDER }}</code> 占位符。修改从下一次 Bot 任务生效。
        </p>
        <p v-if="notice" class="rules-notice">{{ notice }}</p>
        <p v-if="error" class="rules-error">{{ error }}</p>

        <div v-if="confirmReset" class="rules-confirm">
          <span>确定恢复 Bot 自带规范？自定义覆盖文件会被删除。</span>
          <button type="button" @click="reset">恢复默认</button>
          <button type="button" @click="confirmReset = false">取消</button>
        </div>
        <div v-if="confirmDiscard" class="rules-confirm">
          <span>有未保存的修改，确定关闭？</span>
          <button type="button" @click="emit('close')">放弃修改</button>
          <button type="button" @click="confirmDiscard = false">继续编辑</button>
        </div>

        <footer class="rules-actions">
          <span class="rules-count" :class="{ over: overLimit }">{{ draft.length }} / {{ BOT_RULES_MAX_CHARS }}</span>
          <span class="rules-spacer"/>
          <button type="button" class="rules-btn" :disabled="saving || loading || snapshot?.source !== 'file'" @click="confirmReset = true">恢复默认</button>
          <button type="button" class="rules-btn primary" :disabled="saving || loading || !dirty || overLimit" @click="save">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rules-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: grid;
  place-items: center;
  /* safe：万一弹窗仍高出视口，退化为贴顶对齐而不是把标题栏裁出视口 */
  align-items: safe center;
  padding: 24px;
  background: rgb(0 0 0 / 48%);
  backdrop-filter: blur(3px);
}
.rules-panel {
  display: flex;
  flex-direction: column;
  /* 尺寸用视口单位：grid 居中容器里 min(px, 100%) 的百分比会退化成 auto，内容多时弹窗被撑爆；
     calc 里的 48px 对应 overlay 上下/左右各 24px 的 padding */
  width: min(720px, calc(100vw - 48px));
  height: min(760px, calc(100vh - 48px));
  padding: 18px 20px 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.rules-head { display: flex; align-items: center; gap: 12px; }
.rules-avatar { flex: none; box-sizing: border-box; width: 36px; height: 36px; padding: 0; border-radius: 50%; object-fit: cover; }
.rules-title { flex: 1; min-width: 0; }
.rules-title h2 { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--heading); font-size: 16px; font-weight: 600; }
.rules-tag { padding: 1px 6px; border-radius: 4px; background: var(--ok-soft); color: var(--ok); font-size: 10px; font-style: normal; font-weight: 500; }
.rules-meta { display: flex; align-items: center; gap: 8px; margin: 4px 0 0; color: var(--ink3); font-size: 11px; }
.rules-path { overflow: hidden; margin: 3px 0 0; color: var(--ink3); font: 10px var(--font-code); white-space: nowrap; text-overflow: ellipsis; }
.rules-source { padding: 1px 6px; border-radius: 4px; background: var(--hover); color: var(--ink2); }
.rules-source.custom { background: var(--ok-soft); color: var(--ok); }
.rules-close { flex: none; width: 28px; height: 28px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink2); font-size: 18px; line-height: 1; cursor: pointer; }
.rules-close:hover { background: var(--hover); color: var(--ink); }
.rules-field {
  min-height: 0;
  margin: 6px 0 8px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--body);
  font: 12px/1.7 var(--font-code);
  resize: none;
}
.rules-section-label { margin-top: 12px; color: var(--ink2); font-size: 11px; font-weight: 600; }
.rules-default-field { flex: none; box-sizing: border-box; height: min(300px, 40vh); overflow-y: auto; }
.rules-custom-field { flex: 1; }
.rules-field[readonly] { cursor: default; }
.rules-field:focus { outline: 1px solid var(--line); outline-offset: -1px; }
.rules-hint { margin: 0 0 4px; color: var(--ink3); font-size: 11px; line-height: 1.6; }
.rules-hint code { padding: 0 3px; border-radius: 3px; background: var(--hover); font: 11px var(--font-code); }
.rules-notice { margin: 6px 0 0; color: var(--ok); font-size: 11px; }
.rules-error { margin: 6px 0 0; color: var(--danger); font-size: 11px; }
.rules-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--surface); color: var(--ink2); font-size: 11px; }
.rules-confirm button { padding: 3px 9px; border: 0; border-radius: var(--radius-control); background: var(--hover); color: var(--ink2); font-size: 11px; cursor: pointer; }
.rules-confirm button:hover { color: var(--ink); }
.rules-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.rules-count { color: var(--ink3); font: 11px var(--font-code); }
.rules-count.over { color: var(--danger); }
.rules-spacer { flex: 1; }
.rules-btn { padding: 5px 12px; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--raised); color: var(--ink2); font-size: 11px; cursor: pointer; }
.rules-btn:hover { background: var(--hover); color: var(--ink); }
.rules-btn.primary { border-color: transparent; background: var(--accent); color: var(--accent-ink); }
.rules-btn:disabled { opacity: .5; cursor: default; }
</style>
