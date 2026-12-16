<script setup>
defineProps({ bot: Object })
const emit = defineEmits(['fill'])

const jobs = [
  {
    name: '实现功能',
    note: '把需求变成可用的代码',
    prompt: '请帮我实现以下功能。\n\n项目绝对路径：\n功能需求：\n边界情况：\n验收标准：\n\n请先阅读项目约定与相关实现，完成修改后运行必要的检查。',
  },
  {
    name: '修复问题',
    note: '从复现现象找到原因',
    prompt: '请帮我排查并修复问题。\n\n项目绝对路径：\n复现步骤：\n预期行为：\n实际行为：\n报错与日志：\n\n请定位原因，完成必要修改，并验证修复结果。',
  },
  {
    name: '代码审查',
    note: '检查逻辑、边界与隐患',
    prompt: '请帮我做一次代码审查，先不要修改文件。\n\n项目绝对路径：\n审查范围：\n重点关注：\n补充背景：\n\n请按影响程度列出具体问题，标明文件位置和判断依据。',
  },
]
</script>

<template>
  <section class="programmer" :aria-label="`${bot?.name || 'Programmer'} 编程助手`">
    <header>
      <img v-if="bot?.avatar" :src="bot.avatar" alt="" />
      <div>
        <span>{{ bot?.name || 'Programmer' }}</span>
        <h1>今天，写点什么？</h1>
      </div>
    </header>
    <nav aria-label="填写编程任务">
      <button v-for="job in jobs" :key="job.name" type="button" @click="emit('fill', job.prompt)">
        <strong>{{ job.name }}</strong>
        <span class="note">{{ job.note }}</span>
        <span class="arrow" aria-hidden="true">↗</span>
      </button>
    </nav>
    <p class="hint">先读懂项目，再动手。每次改动，都认真验证。</p>
  </section>
</template>

<style scoped>
.programmer { width: min(100%, 440px); margin: 0 auto; padding: 24px 0; color: var(--ink); font-family: var(--font-ui); }
header { display: flex; align-items: center; gap: 16px; }
header img { width: 52px; height: 60px; flex: none; object-fit: contain; border-radius: var(--radius-avatar); }
header > div > span { color: var(--ink2); font-size: 13px; line-height: 1.6; }
h1 { margin: 5px 0 0; color: var(--heading); font-size: clamp(23px, 3vw, 28px); font-weight: 600; line-height: 1.4; letter-spacing: -.04em; }
nav { display: grid; gap: 4px; margin-top: 24px; padding: 6px; border-radius: var(--radius-card); background: var(--hover); }
button { display: grid; grid-template-columns: 76px minmax(0, 1fr) 16px; align-items: center; gap: 12px; width: 100%; padding: 16px 14px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--ink); font-family: var(--font-ui); font-size: 13px; line-height: 1.7; text-align: left; cursor: pointer; }
strong { font-weight: 600; }
.note { color: var(--ink2); }
.arrow { color: var(--info); }
button:hover, button:focus-visible { background: var(--selection); }
button:active { transform: translateY(1px); }
button:focus-visible { outline: 2px solid var(--info); outline-offset: 1px; }
.hint { margin: 16px 0 0; color: var(--ink2); font-size: 12px; line-height: 1.8; }
@media (max-width: 420px) {
  header { gap: 12px; }
  button { grid-template-columns: 64px minmax(0, 1fr) 14px; gap: 8px; padding: 14px 10px; }
  .note { font-size: 12px; }
}
</style>
