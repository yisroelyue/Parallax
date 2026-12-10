<script setup>
import { ref } from 'vue'

defineProps({ bot: Object })
const emit = defineEmits(['fill'])
const subjects = ['物理', '历史', '数学', '文学']
const subject = ref(subjects[0])
</script>

<template>
  <section class="atlas" :aria-label="`${bot?.name || 'Atlas'} 百科助手`">
    <div class="orbit" aria-hidden="true">
      <svg viewBox="0 0 320 320" fill="none">
        <circle cx="160" cy="160" r="132" stroke="var(--line-strong)" />
        <circle cx="160" cy="160" r="92" stroke="var(--line)" />
        <path d="M28 160H292M160 28V292M66 66L254 254M66 254L254 66" stroke="var(--line)" />
        <circle cx="160" cy="28" r="5" fill="var(--info)" />
        <circle cx="253" cy="253" r="5" fill="var(--info)" />
        <circle cx="28" cy="160" r="5" fill="var(--info)" />
      </svg>
      <span class="question-mark">?</span>
      <span class="orbit-word word-a">原理</span>
      <span class="orbit-word word-b">背景</span>
      <span class="orbit-word word-c">联系</span>
    </div>
    <h1>给我讲个有趣的</h1>
    <div class="subjects" role="group" aria-label="选择知识学科">
      <template v-for="(item, index) in subjects" :key="item">
        <span v-if="index" class="separator" aria-hidden="true">|</span>
        <button class="subject" type="button" :aria-pressed="subject === item" @click="subject = item">{{ item }}</button>
      </template>
      <span>知识。</span>
    </div>
    <button class="start" type="button" @click="emit('fill', `给我讲个有趣的${subject}知识。`)">聊聊这个问题<span aria-hidden="true">↗</span></button>
  </section>
</template>

<style scoped>
.atlas { width: min(100%, 440px); margin: 0 auto; padding: 16px 0 24px; font-family: var(--font-ui); color: var(--ink); text-align: center; }
.orbit { position: relative; width: 180px; height: 180px; margin: 0 auto 22px; }
.orbit svg { display: block; width: 100%; height: 100%; }
.question-mark { position: absolute; inset: 0; display: flex; justify-content: center; align-items: center; font-size: 86px; font-weight: 400; line-height: 1; color: var(--info); background: var(--agent-chat-bg); width: 45%; height: 52%; margin: auto; }
.orbit-word { position: absolute; background: var(--agent-chat-bg); padding: 3px 6px; color: var(--ink2); font-size: 11px; line-height: 1.5; }
.word-a { top: 8%; right: 12%; }
.word-b { top: 48%; left: 1%; }
.word-c { bottom: 8%; right: 8%; }
h1 { margin: 0; color: var(--heading); font-size: clamp(21px, 3vw, 26px); line-height: 1.4; font-weight: 600; letter-spacing: -.04em; }
.subjects { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 12px; color: var(--ink2); font-size: 14px; line-height: 1.8; }
.separator { color: var(--ink3); }
button { border: 0; border-radius: var(--radius-control); font-family: var(--font-ui); cursor: pointer; }
.subject { padding: 4px 6px; background: transparent; color: var(--ink2); font-size: inherit; line-height: inherit; }
.subject[aria-pressed="true"] { background: var(--selection); color: var(--ink); }
.subject:hover { background: var(--hover); }
.start { display: inline-flex; align-items: center; gap: 22px; margin-top: 24px; padding: 10px 16px; background: var(--hover); color: var(--ink); font-size: 13px; line-height: 1.6; }
.start span { color: var(--info); }
.start:hover { background: var(--selection); }
button:active { transform: translateY(1px); }
button:focus-visible { outline: 2px solid var(--info); outline-offset: 4px; }
</style>
