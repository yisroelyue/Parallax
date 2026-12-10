<script setup lang="ts">
/**
 * 提问留痕卡：Flutter QuestionRecordCard 的移植。
 * 只读、随会话落盘，挂在 ask_user_question 工具行下。
 * 一问题一卡：顶部条（问题全文 + header 标签）+ 字母徽标选项回显
 * （命中答案绿色徽标强调，跳过不高亮）+ 虚线分隔 + 用户回复。
 */
import type { QuestionPanel } from '@shared/chat'

defineProps<{ panel: QuestionPanel }>()

const LETTERS = 'ABCDEFGH'

function isChosen(panel: QuestionPanel, questionIndex: number, label: string): boolean {
  return (panel.answers[questionIndex] ?? []).includes(label)
}
</script>

<template>
  <div class="qr-panel">
    <div v-for="(question, index) in panel.questions" :key="index" class="qr-card">
      <header class="qr-head">
        <span class="qr-tag">{{ question.header || '问题' }}</span>
        <p class="qr-question">{{ question.question }}</p>
      </header>
      <div class="qr-body">
        <button
          v-for="(option, optionIndex) in question.options"
          :key="option.label"
          type="button"
          class="qr-option"
          :class="{ chosen: isChosen(panel, index, option.label) }"
        >
          <span class="qr-letter">{{ LETTERS[optionIndex] ?? '?' }}</span>
          <span class="qr-label">{{ option.label }}</span>
          <small v-if="option.description">{{ option.description }}</small>
        </button>
      </div>
      <div class="qr-divider" />
      <p class="qr-answer">
        <template v-if="panel.skipped || !(panel.answers[index] ?? []).length">已跳过</template>
        <template v-else>用户回复：{{ (panel.answers[index] ?? []).join('、') }}</template>
      </p>
    </div>
  </div>
</template>

<style scoped>
.qr-panel { display: grid; gap: 8px; margin: 6px 0 2px; }
.qr-card { overflow: hidden; border: 1px solid var(--line-soft); border-radius: var(--radius-card); background: var(--raised); }
.qr-head { display: flex; align-items: flex-start; gap: 9px; padding: 9px 12px; background: var(--bar-bg); }
.qr-tag { flex: none; margin-top: 2px; padding: 1px 7px; border-radius: 4px; background: var(--tag-bg); color: var(--tag-fg); font-size: 12px; }
.qr-question { display: -webkit-box; margin: 0; overflow: hidden; color: var(--ink2); font-size: 14px; line-height: 1.6; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.qr-body { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px 6px; }
.qr-option { display: flex; align-items: center; gap: 6px; padding: 4px 10px 4px 4px; border: 1px solid transparent; border-radius: 999px; background: none; color: var(--ink3); font-size: 13px; }
.qr-option.chosen { border-color: var(--ok); background: var(--ok-soft); color: var(--ink); font-weight: 600; }
.qr-letter { display: grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; background: var(--tag-bg); color: var(--tag-fg); font-size: 11px; font-weight: 600; }
.qr-option.chosen .qr-letter { background: var(--ok); color: var(--surface); }
.qr-option small { color: var(--ink3); font-size: 11px; }
.qr-divider { margin: 4px 12px; border-top: 1px dashed var(--line); }
.qr-answer { margin: 0; padding: 0 12px 10px; color: var(--ink2); font-size: 13px; }
</style>
