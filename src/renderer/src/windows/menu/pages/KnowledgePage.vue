<template>
  <section class="knowledge-page">
    <header class="page-heading"><h1>知识库·记忆</h1><p>管理 Agent 可检索的知识与长期记忆。</p></header>
    <p class="page-empty">知识库与记忆内容将在这里显示</p>
  </section>
</template>

<style scoped>
.knowledge-page {
  width: calc(100% - 120px);
  flex: 1;
  min-height: 0;
  margin: 0 auto;
  padding: 32px 0;
  overflow: auto;
}
.page-heading { margin-bottom: 22px; }
.page-heading h1 { margin: 0; color: var(--heading); font-size: 22px; font-weight: 600; }
.page-heading p, .page-empty { color: var(--ink3); font-size: 13px; }
</style>
