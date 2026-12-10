<script setup>
defineProps({ bot: Object })
</script>

<template>
  <section class="lingo-welcome" :aria-label="`${bot?.name || 'Lingo'} 翻译助手`">
    <h1><img v-if="bot?.avatar" :src="bot.avatar" alt="" />Lingo  翻译</h1>

    <article class="translation-sheet" aria-label="双语对照示例">
      <header class="sheet-head">
        <p class="headword">
          <span class="word" lang="en">petrichor</span>
          <span class="phonetic" aria-label="音标">/ˈpɛtrɪkɔːr/</span>
          <span class="pos">n.</span>
        </p>
        <p class="lang-pair">中文<span aria-hidden="true">→</span>英文</p>
      </header>

      <dl class="sheet-rows">
        <div class="sheet-row">
          <dt>原文</dt>
          <dd>雨后泥土的清香</dd>
        </div>
        <div class="sheet-row">
          <dt>定义</dt>
          <dd>久旱逢雨时，泥土散发出的清新气息。</dd>
        </div>
      </dl>
    </article>
  </section>
</template>

<style scoped>
.lingo-welcome {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: min(100%, 480px);
  margin: 0 auto;
  padding: 24px 0;
  color: var(--ink);
  font-family: var(--font-ui);
}
h1 {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin: 0;
  color: var(--heading);
  font-size: clamp(18px, 2.8vw, 28px);
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -1.2px;
}
h1 img { width: 34px; height: 34px; flex: none; object-fit: contain; }

/* 卡片吃满可用宽度，靠「左字段 + 右标签」把横向空间用起来，避免内容缩在左侧。 */
.translation-sheet {
  margin: 0;
  padding: 20px 24px 22px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-card);
  background: var(--panel-card-bg);
  box-shadow: var(--shadow-card);
}
.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.headword {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 0;
}
.word {
  color: var(--ink);
  font-size: 26px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.4px;
}
/* 主词与释义之间补一层过渡：音标 + 词性，视线不至于从 26px 直接跳到 13px。 */
.phonetic { color: var(--ink2); font-size: 13px; line-height: 1.4; }
.pos {
  padding: 1px 6px;
  border-radius: var(--radius-tag);
  background: var(--tag-bg);
  color: var(--tag-fg);
  font-size: 11px;
  line-height: 1.5;
}
/* 全页唯一彩色点：与蓝色头像呼应，其余保持中性灰。 */
.lang-pair {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--info-soft);
  color: var(--info);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}
.sheet-rows {
  display: grid;
  gap: 8px;
  margin: 16px 0 0;
  padding: 16px 0 0;
  border-top: 1px solid var(--line-soft);
}
.sheet-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  column-gap: 12px;
  align-items: baseline;
}
.sheet-row dt {
  color: var(--ink2);
  font-size: 11px;
  line-height: 1.8;
  letter-spacing: 0.08em;
}
.sheet-row dd {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
@media (max-width: 420px) {
  .lingo-welcome { gap: 16px; }
  .translation-sheet { padding: 16px 18px 18px; }
  .word { font-size: 22px; }
  .sheet-rows { margin-top: 12px; padding-top: 12px; }
}
</style>
