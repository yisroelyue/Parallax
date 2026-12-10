<script setup>
defineProps({ bot: Object })
</script>

<template>
  <section class="welcome" aria-label="Codex 代理">
    <div class="sketch" aria-hidden="true">
      <svg viewBox="0 0 240 200" fill="none">
        <rect class="sheet rear" x="48" y="24" width="166" height="132" />
        <rect class="sheet" x="26" y="44" width="176" height="130" />
        <path class="detail" d="M26 70H202" />
        <circle cx="40" cy="57" r="2" fill="var(--info)" />
        <circle cx="48" cy="57" r="2" fill="var(--ink3)" />
        <g v-if="bot?.avatar">
          <rect class="avatar-bg" x="98" y="47" width="20" height="20" />
          <image :href="bot.avatar" x="100" y="49" width="16" height="16" preserveAspectRatio="xMidYMid meet" />
        </g>
        <text x="124" y="61">Codex 代理</text>
        <g>
          <path d="M72 94L56 110L72 126M112 94L128 110L112 126M100 88L84 132" stroke="var(--info)" stroke-width="2" />
          <path class="detail" d="M44 150H112M130 92H180M144 104H180M144 116H168" />
          <rect class="signal" x="158" y="138" width="52" height="44" />
          <path d="M184 150V170M174 160H194" stroke="var(--info)" stroke-width="2" />
        </g>
      </svg>
    </div>
  </section>
</template>

<style scoped>
.welcome {
  width: min(100%, 344px);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 16px 12px 24px;
  font-family: var(--font-ui);
  color: var(--ink);
}
.sketch svg {
  display: block;
  width: 100%;
  height: auto;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sketch .sheet { fill: var(--raised); stroke: var(--ink3); rx: var(--radius-control); }
.sketch .rear { fill: var(--sunken); stroke: var(--line-strong); }
.sketch .detail { stroke: var(--line-strong); }
.sketch .signal { fill: var(--info-soft); stroke: var(--info); rx: var(--radius-control); }
.sketch .avatar-bg { fill: var(--app-icon-bg); rx: var(--radius-avatar); }
.sketch text { fill: var(--ink); font-family: var(--font-ui); font-size: 11px; font-weight: 500; stroke: none; }
</style>
