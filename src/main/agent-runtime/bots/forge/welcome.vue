<script setup>
defineProps({ bot: Object })
const emit = defineEmits(['fill'])

function start() {
  emit('fill', '帮我创建一个 Bot。\nBot 名称：\n核心功能：\n所需工具：读取文件/修改文件/桌面操作/联网搜索')
}
</script>

<template>
  <section class="forge-welcome" :aria-label="`${bot?.name || 'Forge'} 创建助手`">
    <div class="identity">
      <img v-if="bot?.avatar" :src="bot.avatar" alt="" />
      <span>{{ bot?.name || 'Forge' }}</span>
    </div>
    <h1>添加一个Bot帮手</h1>
    <p class="intro">可以帮你<span>写邮件</span><span class="separator">/</span><span>查快递</span><span class="separator">/</span><span>找资料</span>。</p>
    <button type="button" @click="start">开始构思<span aria-hidden="true">→</span></button>
  </section>
</template>

<style scoped>
.forge-welcome {
  width: min(100%, 400px);
  margin: 0 auto;
  padding: 20px 0;
  color: var(--ink);
  font-family: var(--font-ui);
}
.identity { display: flex; align-items: center; gap: 8px; color: var(--ink2); font-size: 13px; line-height: 1.6; }
.identity img { width: 24px; height: 24px; object-fit: contain; }
h1 { margin: 20px 0 12px; color: var(--heading); font-size: clamp(24px, 3vw, 30px); line-height: 1.4; font-weight: 600; letter-spacing: -.04em; }
.intro { margin: 0; color: var(--ink2); font-size: 14px; line-height: 1.9; }
.intro > span:not(.separator) { color: var(--ink); white-space: nowrap; }
.separator { margin: 0 8px; color: var(--ink3); }
button { display: inline-flex; align-items: center; gap: 24px; margin-top: 28px; padding: 11px 18px; border: 0; border-radius: var(--radius-control); background: var(--ink); color: var(--surface); font-family: var(--font-ui); font-size: 13px; line-height: 1.6; font-weight: 600; cursor: pointer; }
button:hover { background: var(--ink2); }
button:active { transform: translateY(1px); }
button:focus-visible { outline: 2px solid var(--info); outline-offset: 4px; }
</style>
