<script setup lang="ts">
import { ref } from 'vue'
import AgentAvatar from './AgentAvatar.vue'
import type { BotCard } from '@shared/bot-protocol'

defineProps<{ bot?: BotCard }>()

const selected = ref('')
const features = [
  {
    id: 'memory', title: '记忆', description: '记下你的偏好，下次对话接着用',
    details: '把常用偏好、工作习惯和重要信息告诉我，需要时可以保存为记忆，供后续对话参考。你也可以在资料窗口的「记忆」中查看和管理。',
    icon: 'M5 4h12a2 2 0 0 1 2 2v14H7a3 3 0 0 1-3-3V5a1 1 0 0 1 1-1ZM4 16h15M9 4v7l3-2 3 2V4',
  },
  {
    id: 'todo', title: '待办', description: '把想做的事记下来，安排定时提醒',
    details: '随时记录要做的事，在资料窗口的「待办」中查看、编辑、标记重要或完成。需要提醒时，告诉我具体时间；定时提醒在应用运行期间触发。',
    icon: 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1 8 3 3 5-6',
  },
  {
    id: 'tasks', title: '多任务', description: '委托 Bot 分头处理，随时查看进展',
    details: '把复杂工作交给我，我可以拆分任务，委托合适的 Bot 分头处理，并汇总结果。执行期间，可在资料窗口的「当前任务」中查看进展。',
    icon: 'M5 5h5v5H5zM14 14h5v5h-5zM14 5h5v5h-5zM5 14h5v5H5zM10 7.5h4m-6.5 2.5v4m9-4v4m-6.5 2.5h4',
  },
  {
    id: 'apps', title: '子应用', description: '打开专用工作空间，处理不同类型的工作',
    details: '子应用为不同工作提供独立窗口和专用操作。可以从资料窗口底部的应用入口打开，在专用工作空间中继续处理内容。',
    icon: 'M4.5 3h4A1.5 1.5 0 0 1 10 4.5v4A1.5 1.5 0 0 1 8.5 10h-4A1.5 1.5 0 0 1 3 8.5v-4A1.5 1.5 0 0 1 4.5 3Zm11 0h4A1.5 1.5 0 0 1 21 4.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 14 8.5v-4A1.5 1.5 0 0 1 15.5 3Zm-11 11h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 8.5 21h-4A1.5 1.5 0 0 1 3 19.5v-4A1.5 1.5 0 0 1 4.5 14ZM14 17.5h7m-3.5-3.5v7',
  },
]

function select(feature: typeof features[number]): void {
  selected.value = selected.value === feature.id ? '' : feature.id
}
</script>

<template>
  <div class="card-welcome-scroll">
    <section v-if="bot" class="card-welcome" aria-labelledby="card-bot-welcome-title">
      <div class="identity"><img class="bot-identity-avatar" :src="bot.avatar" alt=""
                                 :style="bot.avatarBg ? { background: bot.avatarBg } : undefined"/><span>{{ bot.name }}</span></div>
      <h1 id="card-bot-welcome-title">{{ bot.name }}</h1>
      <p class="intro">{{ bot.description }}</p>
      <p class="hint">在下方输入内容，继续这个任务。</p>
    </section>
    <section v-else class="card-welcome" aria-labelledby="card-welcome-title">
      <div class="identity"><span class="identity-logo"><AgentAvatar /></span><span>Parallax</span></div>
      <h1 id="card-welcome-title">从一件小事开始</h1>
      <p class="intro">整理想法，记住要事，或把任务交给我。</p>
      <div class="features" aria-label="可以使用的功能">
        <div v-for="feature in features" :key="feature.id" class="feature-item">
        <button :id="`card-feature-${feature.id}`" type="button" class="feature"
                :aria-expanded="selected === feature.id" :aria-controls="`card-feature-details-${feature.id}`"
                @click="select(feature)">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="feature.icon" /></svg>
          <span class="feature-copy"><strong>{{ feature.title }}</strong><small>{{ feature.description }}</small></span>
          <svg class="icon arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        <div v-show="selected === feature.id" :id="`card-feature-details-${feature.id}`" class="feature-details"
             role="region" :aria-labelledby="`card-feature-${feature.id}`">
          <p>{{ feature.details }}</p>
        </div>
        </div>
      </div>
      <p class="hint">点击了解功能，或直接在下方告诉我。</p>
    </section>
  </div>
</template>

<style scoped>
.card-welcome-scroll {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 0 40px;
  container-type: inline-size;
  font-family: var(--font-ui);
  color: var(--ink);
}
.card-welcome { width: 100%; max-width: 424px; margin: auto; padding: 24px 0; }
.identity { display: flex; align-items: center; gap: 10px; color: var(--ink2); font-size: 14px; }
.identity-logo { display: block; width: 30px; height: 30px; flex: none; }
.bot-identity-avatar { width: 30px; height: 30px; flex: none; object-fit: cover; border-radius: var(--radius-control); }
h1 { margin: 22px 0 10px; color: var(--ink); font-size: 28px; font-weight: 600; line-height: 1.45; letter-spacing: -.035em; }
.intro { margin: 0; color: var(--ink2); font-size: 14px; line-height: 1.9; }
.features { display: grid; gap: 2px; margin-top: 28px; }
.feature {
  display: grid;
  grid-template-columns: 22px 1fr 18px;
  align-items: center;
  gap: 12px;
  width: calc(100% + 24px);
  margin-left: -12px;
  padding: 13px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast), color var(--duration-fast);
}
.feature:hover, .feature[aria-expanded='true'] { background: var(--raised); }
.feature:focus-visible { outline: 2px solid var(--info); outline-offset: 4px; }
.feature-copy { min-width: 0; }
.feature strong { display: block; font-size: 14px; font-weight: 500; line-height: 22px; }
.feature small { display: block; margin-top: 2px; color: var(--ink2); font-size: 12px; line-height: 21px; }
.icon { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; color: var(--ink2); }
.arrow { width: 15px; transition: transform var(--duration-fast); }
.feature[aria-expanded='true'] .arrow { transform: rotate(180deg); }
.feature-details { padding: 8px 30px 12px 34px; color: var(--ink2); font-size: 12px; line-height: 1.9; }
.feature-details p { margin: 0; }
.hint { margin: 22px 0 0; color: var(--ink2); font-size: 12px; line-height: 1.8; }
.identity { animation: settle .5s both; }
h1, .intro { animation: settle .5s .08s both; }
.features { animation: settle .55s .16s both; }
.hint { animation: settle .5s .24s both; }
@keyframes settle {
  from { opacity: 0; transform: translateY(7px); }
  to { opacity: 1; transform: translateY(0); }
}
@container (max-width: 380px) {
  h1 { font-size: 24px; }
  .feature { gap: 9px; }
  .card-welcome { padding: 16px 0 24px; }
}
@media (max-width: 520px) {
  .card-welcome-scroll { padding: 0 26px; }
}
@media (prefers-reduced-motion: reduce) {
  .identity, h1, .intro, .features, .hint { animation: none; }
  .feature, .arrow { transition: none; }
}
</style>
