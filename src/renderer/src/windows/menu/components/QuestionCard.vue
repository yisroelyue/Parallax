<script setup lang="ts">
/**
 * 进行中提问卡：Flutter AgentQuestionPanel 的移植，挂在输入框正上方。
 * choice 单选：点选项直接提交本题（零操作路径）；multiSelect：勾选后
 * 「确认本题并继续」；每题支持自定义答案（可与选项合并）。
 * 多题逐题确认，全部确认后一次性 user.answer；Esc = 取消提问（终止提问方本轮）。
 */
import { computed, reactive, ref, watch } from 'vue'
import { chat } from '../chat'

const current = computed(() => chat.state.question?.questions[progress.index] ?? null)

const progress = reactive({ index: 0 })
/** 每题已确认的答案；未到达的题为空数组（不提交） */
const collected = ref<string[][]>([])
/** 当前题的勾选与自定义输入 */
const checked = ref<Set<string>>(new Set())
const custom = ref('')

watch(
  () => chat.state.question?.id,
  () => {
    progress.index = 0
    collected.value = chat.state.question ? chat.state.question.questions.map(() => []) : []
    checked.value = new Set()
    custom.value = ''
  },
)

function resetCurrent(): void {
  checked.value = new Set()
  custom.value = ''
}

/** 确认当前题：记录答案并推进；全部确认后整组提交。 */
function confirmCurrent(answers: string[]): void {
  if (!chat.state.question) return
  collected.value[progress.index] = answers
  progress.index += 1
  resetCurrent()
  if (progress.index >= chat.state.question.questions.length) {
    chat.answer(collected.value.map((item) => item ?? []))
  }
}

function toggleOption(label: string): void {
  const next = new Set(checked.value)
  if (next.has(label)) next.delete(label)
  else next.add(label)
  checked.value = next
}

/** 单选点击即提交；多选点选项只勾选 */
function handleOptionClick(label: string): void {
  if (current.value?.multiSelect) toggleOption(label)
  else confirmCurrent(mergeCustom([label]))
}

function mergeCustom(labels: string[]): string[] {
  const value = custom.value.trim()
  return value ? [...labels, value] : labels
}

function confirmMulti(): void {
  confirmCurrent(mergeCustom([...checked.value]))
}

function confirmCustom(): void {
  const value = custom.value.trim()
  if (!value) return
  confirmCurrent(mergeCustom([...checked.value]))
}

/** Esc：取消提问（用户不回答，终止提问方本轮） */
function cancelQuestion(): void {
  if (!chat.state.question) return
  chat.cancelQuestion()
}
</script>

<template>
  <div v-if="current" class="question-card" @keydown.esc.stop.prevent="cancelQuestion">
    <header class="qc-head">
      <span class="qc-tag">{{ current.header || '需要确认' }}</span>
      <span class="qc-count">{{ progress.index + 1 }} / {{ chat.state.question?.questions.length }}</span>
    </header>
    <div class="qc-scroll">
      <p class="qc-question">{{ current.question }}</p>
      <div v-if="current.type !== 'text' && current.options?.length" class="qc-options">
        <button
          v-for="option in current.options"
          :key="option.label"
          type="button"
          class="qc-option"
          :class="{ checked: current.multiSelect ? checked.has(option.label) : false }"
          @click="handleOptionClick(option.label)"
        >
          <i v-if="current.multiSelect" class="checkbox" />
          <span class="label">{{ option.label }}</span>
          <small v-if="option.description">{{ option.description }}</small>
        </button>
      </div>
      <div class="qc-custom">
        <input
          v-model="custom"
          type="text"
          placeholder="或输入自定义答案"
          @keydown.enter.prevent="confirmCustom"
        />
        <button v-if="current.multiSelect" type="button" class="qc-confirm" @click="confirmMulti">确认本题并继续</button>
      </div>
    </div>
    <footer class="qc-hint">Enter 确认本题并继续 · 空答案不提交 · Esc 取消提问并停止本轮</footer>
  </div>
</template>

<style scoped>
.question-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  margin-bottom: 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.qc-head { display: flex; align-items: center; justify-content: space-between; padding: 9px 14px; border-bottom: 1px solid var(--line-soft); }
.qc-tag { padding: 1px 8px; border-radius: 4px; background: var(--accent-soft); color: var(--accent-deep); font-size: 10px; font-weight: 600; }
.qc-count { color: var(--ink3); font-size: 10px; font-family: var(--font-code); }
.qc-scroll { max-height: 360px; overflow-y: auto; padding: 12px 14px; }
.qc-question { margin: 0 0 10px; overflow: hidden; color: var(--ink); font-size: 13px; white-space: nowrap; text-overflow: ellipsis; }
.qc-options { display: grid; gap: 6px; }
.qc-option { display: flex; align-items: center; gap: 9px; padding: 9px 12px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--surface); color: var(--ink2); font-size: 12px; text-align: left; transition: border-color var(--duration-fast), background var(--duration-fast); }
.qc-option:hover { border-color: var(--accent-deep); background: var(--hover); color: var(--ink); }
.qc-option.checked { border-color: var(--accent-deep); background: var(--accent-soft); color: var(--ink); }
.checkbox { flex: none; width: 14px; height: 14px; border: 1px solid var(--line); border-radius: 4px; background: var(--raised); }
.qc-option.checked .checkbox { border-color: var(--accent-deep); background: var(--accent-deep); box-shadow: inset 0 0 0 3px var(--raised); }
.qc-option small { margin-left: auto; overflow: hidden; color: var(--ink3); font-size: 10px; white-space: nowrap; text-overflow: ellipsis; }
.qc-custom { display: flex; gap: 8px; margin-top: 10px; }
.qc-custom input { flex: 1; min-width: 0; padding: 8px 11px; border: 1px solid var(--line-soft); border-radius: var(--radius-control); background: var(--surface); color: var(--body); font-size: 12px; outline: none; }
.qc-custom input:focus { border-color: var(--accent-deep); }
.qc-confirm { flex: none; padding: 8px 14px; border: 0; border-radius: var(--radius-control); background: var(--accent-deep); color: var(--surface); font-size: 11px; font-weight: 600; }
.qc-confirm:hover { filter: brightness(1.08); }
.qc-hint { padding: 7px 14px; border-top: 1px solid var(--line-soft); color: var(--ink3); font-size: 10px; }
</style>
