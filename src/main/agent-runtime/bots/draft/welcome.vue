<script setup>
import { shallowRef } from 'vue'

defineProps({ bot: Object })
const emit = defineEmits(['fill'])

const directions = [
  {
    name: '界面原型',
    prompt: '帮我设计一个界面原型图。\n产品 / 页面：\n使用者与场景：\n需要展示的内容和核心操作：\n喜欢的风格或参考：',
  },
  {
    name: '流程与架构',
    prompt: '帮我画一张流程或架构图。\n要说明的流程 / 系统：\n包含的角色或模块：\n关键步骤与关系：\n需要重点解释的部分：',
  },
  {
    name: '产品概念',
    prompt: '帮我设计一个产品概念。\n产品想法：\n使用场景与目标人群：\n想展示的形态、功能或材质：\n风格与其他要求：',
  },
]
const active = shallowRef(directions[0])
</script>

<template>
  <section class="draft-welcome" :aria-label="`${bot?.name || 'Draft'} 设计稿助手`">
    <div class="sketch" aria-hidden="true">
      <svg v-if="active === directions[0]" viewBox="0 0 240 200" fill="none">
        <rect class="sheet rear" x="48" y="24" width="166" height="132" />
        <rect class="sheet" x="26" y="44" width="176" height="130" />
        <path class="detail" d="M26 68H202" />
        <circle cx="40" cy="56" r="2" fill="var(--info)" />
        <circle cx="48" cy="56" r="2" fill="var(--ink3)" />
        <circle cx="56" cy="56" r="2" fill="var(--line-strong)" />
        <rect class="signal" x="40" y="82" width="62" height="58" />
        <path d="M48 126L63 108L74 119L84 107L95 126" stroke="var(--info)" />
        <circle cx="56" cy="96" r="4" fill="var(--info)" stroke="none" />
        <path d="M116 88H174M116 98H156" stroke="var(--ink3)" />
        <path class="detail" d="M116 114H184M116 124H174M40 154H90" />
        <rect x="116" y="138" width="42" height="12" fill="var(--info)" stroke="none" class="small-block" />
        <path d="M188 152L208 164L198 168L194 178Z" fill="var(--raised)" stroke="var(--info)" />
      </svg>
      <svg v-else-if="active === directions[1]" viewBox="0 0 240 200" fill="none">
        <path d="M120 58V80M120 116V130Q120 138 112 138H66Q58 138 58 146V154M120 130Q120 138 128 138H174Q182 138 182 146V154" stroke="var(--ink3)" />
        <path d="M116 74L120 80L124 74M54 148L58 154L62 148M178 148L182 154L186 148" stroke="var(--info)" />
        <rect class="sheet" x="84" y="22" width="72" height="36" />
        <rect class="signal" x="76" y="80" width="88" height="36" />
        <rect class="sheet" x="22" y="154" width="72" height="32" />
        <rect class="sheet" x="146" y="154" width="72" height="32" />
        <text x="120" y="44">需求</text>
        <text x="120" y="102" class="signal-label">拆解与规划</text>
        <text x="58" y="174">设计</text>
        <text x="182" y="174">验证</text>
        <circle cx="120" cy="138" r="3" fill="var(--info)" stroke="none" />
      </svg>
      <svg v-else viewBox="0 0 240 200" fill="none">
        <path d="M34 174H206" stroke="var(--line-strong)" />
        <path d="M124 85L100 159H180L156 85Z" fill="var(--info-soft)" stroke="none" />
        <path d="M91 160L80 96L123 54" stroke="var(--ink3)" stroke-width="4" />
        <circle cx="80" cy="96" r="5" fill="var(--raised)" stroke="var(--ink3)" />
        <path d="M117 44Q121 35 131 39L153 48Q162 52 159 62L154 75L109 57Z" fill="var(--raised)" stroke="var(--ink3)" />
        <path d="M109 57L154 75L164 88Q142 99 102 74Z" fill="var(--info-soft)" stroke="var(--info)" />
        <path d="M102 74Q126 74 164 88" stroke="var(--info)" />
        <path d="M65 160Q90 149 115 160V167Q90 179 65 167Z" fill="var(--raised)" stroke="var(--ink3)" />
        <path d="M65 160Q90 172 115 160" stroke="var(--line-strong)" />
        <path d="M183 55V147M179 60L183 55L187 60M179 142L183 147L187 142" stroke="var(--line-strong)" />
        <path d="M173 55H193M173 147H193" stroke="var(--line)" />
      </svg>
    </div>
    <div class="controls">
      <div class="directions" role="group" aria-label="选择设计方向">
        <template v-for="(item, index) in directions" :key="item.name">
          <span v-if="index" class="separator" aria-hidden="true">|</span>
          <button class="direction" type="button" :aria-pressed="active === item" @click="active = item">
            {{ item.name }}
          </button>
        </template>
      </div>
      <button class="start" type="button" @click="emit('fill', active.prompt)">
        开始设计<span aria-hidden="true">↗</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.draft-welcome {
  display: grid;
  justify-items: center;
  gap: 22px;
  width: min(100%, 440px);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 16px 12px 24px;
  font-family: var(--font-ui);
  color: var(--ink);
  text-align: center;
}
.sketch { width: min(100%, 216px); }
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
.sketch .small-block { rx: var(--radius-tag); }
.sketch text { fill: var(--ink2); font-family: var(--font-ui); font-size: 11px; text-anchor: middle; stroke: none; }
.sketch .signal-label { fill: var(--info); }
.controls { min-width: 0; }
.directions {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--ink2);
  font-size: 14px;
  line-height: 1.8;
}
.separator { color: var(--ink3); }
button {
  border: 0;
  border-radius: var(--radius-control);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard);
}
.direction {
  min-height: 44px;
  padding: 4px 6px;
  background: transparent;
  color: var(--ink2);
  font-size: inherit;
  line-height: inherit;
}
.direction[aria-pressed="true"] { background: var(--selection); color: var(--ink); }
.direction:hover { background: var(--hover); }
.start {
  display: inline-flex;
  align-items: center;
  gap: 22px;
  min-height: 44px;
  margin-top: 24px;
  padding: 10px 16px;
  background: var(--ink);
  color: var(--surface);
  font-size: 13px;
  line-height: 1.6;
}
.start span { color: inherit; }
.start:hover { background: var(--ink2); }
button:active { transform: translateY(1px); }
button:focus-visible { outline: 2px solid var(--info); outline-offset: 4px; }
@media (max-width: 340px) {
  .directions { gap: 4px; font-size: 13px; }
  .direction { padding-inline: 4px; }
}
@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
}
</style>
