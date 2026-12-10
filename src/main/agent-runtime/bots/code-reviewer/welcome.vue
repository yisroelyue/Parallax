<script setup>
defineProps({ bot: Object })
const emit = defineEmits(['fill'])

function start() {
  emit('fill', '请审核以下项目是否是可提交状态。\n项目绝对路径：\n补充背景或重点关注：\n请先确认默认 changelist 的识别依据与实际范围，再检查代码和必要验证，给出是否可提交的结论及具体问题位置。')
}
</script>

<template>
  <section class="review" :aria-label="`${bot?.name || 'CodeReviewer'} 代码审核`">
    <header>
      <img v-if="bot?.avatar" :src="bot.avatar" alt="" />
      <span>{{ bot?.name || 'CodeReviewer' }}</span>
    </header>
    <h1>代码审查与缺陷检测</h1>
    <div class="review-sheet">
      <dl>
        <div><dt>审查范围</dt><dd>基于Git版本控制</dd></div>
        <div><dt>关注重点</dt><dd>正确性、边界与回归风险</dd></div>
        <div><dt>交付结果</dt><dd>提交结论与具体代码位置</dd></div>
      </dl>
      <button type="button" @click="start">开始审核<span aria-hidden="true">↗</span></button>
    </div>
  </section>
</template>

<style scoped>
.review { width: min(100%, 520px); margin: 0 auto; padding: 24px 0; color: var(--ink); font-family: var(--font-ui); }
header { display: flex; align-items: center; gap: 9px; color: var(--ink2); font-size: 13px; line-height: 1.6; }
header img { box-sizing: border-box; width: 28px; height: 28px; padding: 3px; object-fit: contain; border-radius: var(--radius-avatar); background: var(--app-icon-bg); }
h1 { margin: 18px 0 22px; color: var(--heading); font-size: clamp(23px, 3vw, 28px); font-weight: 600; line-height: 1.4; letter-spacing: -.04em; }
.review-sheet { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 20px; padding: 22px; border-radius: var(--radius-card); background: var(--hover); }
dl { display: grid; gap: 16px; margin: 0; font-size: 13px; line-height: 1.8; }
dl > div { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 16px; }
dt { color: var(--ink2); }
dd { margin: 0; color: var(--ink); }
button { display: inline-flex; align-items: center; gap: 16px; padding: 10px 14px; border: 0; border-radius: var(--radius-control); background: var(--ink); color: var(--surface); font-family: var(--font-ui); font-size: 13px; font-weight: 600; line-height: 1.6; white-space: nowrap; cursor: pointer; }
button:hover { background: var(--ink2); }
button:active { transform: translateY(1px); }
button:focus-visible { outline: 2px solid var(--info); outline-offset: 4px; }
@media (max-width: 420px) {
  .review-sheet { gap: 14px; padding: 18px; }
  dl > div { gap: 10px; }
}
</style>
