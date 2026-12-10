<script setup>
defineProps({ bot: Object })
</script>

<template>
  <section class="welcome" aria-label="Claude 代理">
    <div class="sketch" aria-hidden="true">
      <svg viewBox="0 0 240 200" fill="none">
        <rect class="sheet rear" x="62" y="24" width="128" height="144" />
        <rect class="sheet" x="42" y="38" width="128" height="144" />
        <g v-if="bot?.avatar">
          <rect class="avatar-bg" x="56" y="46" width="20" height="20" />
          <image :href="bot.avatar" x="58" y="48" width="16" height="16" preserveAspectRatio="xMidYMid meet" />
        </g>
        <text x="82" y="60">Claude 代理</text>
        <path class="detail" d="M58 74H154" />
        <g>
          <rect class="signal" x="58" y="90" width="16" height="16" />
          <path d="M62 98L66 102L72 94M86 98H146" stroke="var(--info)" />
          <path class="detail" d="M58 121H74M86 121H140M58 144H74M86 144H132" />
          <rect class="signal" x="145" y="130" width="58" height="44" />
          <path d="M163 142L155 152L163 162M185 142L193 152L185 162M178 140L170 164" stroke="var(--info)" />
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
