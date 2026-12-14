<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref} from 'vue'
import * as echarts from 'echarts'
import type {ECharts, EChartsOption} from 'echarts'
import type {TokenUsageModelStat, TokenUsageSnapshot} from '@shared/types'

/** 用量统计：支持弹窗与资料窗口内嵌展示，数据源为 window.parallax.usage.stats。 */

const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
const emit = defineEmits<{ close: [] }>()

const snapshot = ref<TokenUsageSnapshot | null>(null)
const loading = ref(true)
const charts = ref<HTMLElement[]>([])
const instances: ECharts[] = []
let disposed = false

/** 统计快照存在时始终显示图表；零用量也保留图表和零值 */
const hasSnapshot = computed(() => snapshot.value !== null)

/** 今日概览 tile：数据未就绪时给零值占位，模板不必判空 */
const todayTiles = computed(() => snapshot.value?.today ?? {inputTokens: 0, outputTokens: 0, requests: 0, cacheReadTokens: 0, activeModels: 0})

/** 命中率分母用输入 tokens（缓存只作用于输入侧，且输入已包含命中部分） */
const cacheHitRate = computed(() => {
  const today = todayTiles.value
  return today.inputTokens > 0 ? `${Math.round((today.cacheReadTokens / today.inputTokens) * 100)}%` : '—'
})

/** 分类色固定顺序（accent/info/ok/danger）；色值全部取自 tokens.css，不在组件写死 */
const CATEGORY_VARS = ['--accent', '--info', '--ok', '--danger'] as const

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

/** 日期 YYYY-MM-DD → MM-DD 轴标签 */
function dayLabel(date: string): string {
  return date.slice(5)
}

/** 饼图数据：Top4 依序上色，其余并入灰色「其他」——固定顺序取色，不循环生成色相 */
function pieData(models: TokenUsageModelStat[], colors: string[]) {
  const data = models.slice(0, CATEGORY_VARS.length).map((item, index) => ({
    name: item.model,
    value: item.inputTokens + item.outputTokens,
    itemStyle: {color: colors[index]},
  }))
  const rest = models.slice(CATEGORY_VARS.length)
  if (rest.length) {
    data.push({
      name: '其他',
      value: rest.reduce((total, item) => total + item.inputTokens + item.outputTokens, 0),
      itemStyle: {color: cssVar('--ink3')},
    })
  }
  return data
}

function buildOptions(data: TokenUsageSnapshot): EChartsOption[] {
  const zeroUsage = data.totals.requests === 0
  const colors = CATEGORY_VARS.map(cssVar)
  const heading = cssVar('--heading')
  const ink2 = cssVar('--ink2')
  const ink3 = cssVar('--ink3')
  const line = cssVar('--line')
  const lineSoft = cssVar('--line-soft')
  const raised = cssVar('--raised')
  const labels = data.days.map(day => dayLabel(day.date))
  const tooltip = {backgroundColor: raised, borderColor: line, borderWidth: 1, padding: [6, 10], textStyle: {color: ink2, fontSize: 11}}

  return [
    {
      title: {text: '近七日 Token 消耗', textStyle: {fontSize: 13, fontWeight: 500, color: heading}},
      tooltip: {trigger: 'axis', ...tooltip},
      legend: {top: 4, right: 4, itemWidth: 12, itemHeight: 3, icon: 'rect', textStyle: {color: ink3, fontSize: 10}},
      grid: {left: 44, right: 16, top: 48, bottom: 28},
      xAxis: {type: 'category', data: labels, boundaryGap: false,
        axisLabel: {color: ink3, fontSize: 10}, axisLine: {lineStyle: {color: line}}, axisTick: {show: false}},
      yAxis: {type: 'value',
        axisLabel: {color: ink3, fontSize: 10, formatter: (value: number) => formatTokens(value)},
        splitLine: {lineStyle: {color: lineSoft, type: 'dashed'}}},
      series: [
        {name: '输入', type: 'line', smooth: true, showSymbol: zeroUsage, label: {show: zeroUsage, position: 'top', color: ink3, formatter: '0'}, lineStyle: {width: 2}, areaStyle: {opacity: 0.12}, data: data.days.map(day => day.inputTokens)},
        {name: '输出', type: 'line', smooth: true, showSymbol: zeroUsage, label: {show: zeroUsage, position: 'top', color: ink3, formatter: '0'}, lineStyle: {width: 2}, areaStyle: {opacity: 0.12}, data: data.days.map(day => day.outputTokens)},
        {name: '缓存命中', type: 'line', smooth: true, showSymbol: false, lineStyle: {width: 2, type: 'dashed'}, data: data.days.map(day => day.cacheReadTokens)},
      ],
      color: [cssVar('--info'), cssVar('--accent'), cssVar('--ok')],
    },
    {
      title: {text: '模型消耗占比', textStyle: {fontSize: 13, fontWeight: 500, color: heading}},
      tooltip: {trigger: 'item', ...tooltip},
      series: [{
        type: 'pie', radius: ['42%', '66%'], center: ['50%', '58%'],
        // 切片间 2px 表面留白 + 名称/占比直标：tokens 色板对色觉障碍不够稳，靠二级编码兜底
        itemStyle: {borderColor: raised, borderWidth: 2, borderRadius: 4},
        label: {color: ink2, fontSize: 10, lineHeight: 14, formatter: '{b}\n{d}%'},
        labelLine: {lineStyle: {color: line}},
        data: pieData(data.models, colors),
      }],
      ...(zeroUsage ? {graphic: {type: 'text', left: 'center', top: '58%', style: {text: '0', fill: ink3, fontSize: 18}}} : {}),
    },
    {
      title: {text: '近七日请求次数', textStyle: {fontSize: 13, fontWeight: 500, color: heading}},
      tooltip: {trigger: 'axis', ...tooltip, axisPointer: {type: 'shadow'}},
      grid: {left: 36, right: 16, top: 48, bottom: 28},
      xAxis: {type: 'category', data: labels,
        axisLabel: {color: ink3, fontSize: 10}, axisLine: {lineStyle: {color: line}}, axisTick: {show: false}},
      yAxis: {type: 'value', minInterval: 1,
        axisLabel: {color: ink3, fontSize: 10},
        splitLine: {lineStyle: {color: lineSoft, type: 'dashed'}}},
      series: [{type: 'bar', barMaxWidth: 26, label: {show: zeroUsage, position: 'top', color: ink3, formatter: '0'}, itemStyle: {color: cssVar('--accent'), borderRadius: [4, 4, 0, 0]}, data: data.days.map(day => day.requests)}],
    },
  ]
}

function setChartElement(element: unknown, index: number): void {
  if (element instanceof HTMLElement) charts.value[index] = element
}

function renderCharts(): void {
  const data = snapshot.value
  if (!data) return
  const options = buildOptions(data)
  for (const [index, element] of charts.value.entries()) {
    const option = options[index]
    if (!option) continue
    const chart = echarts.init(element)
    chart.setOption(option)
    instances.push(chart)
  }
}

onMounted(async () => {
  window.addEventListener('resize', resizeCharts)
  try {
    snapshot.value = await window.parallax.usage.stats()
  } catch {
    snapshot.value = null
  }
  loading.value = false
  // 图表容器随 v-if/v-else 渲染，等 DOM 就绪再 init
  await nextTick()
  if (!disposed) renderCharts()
})

function resizeCharts(): void {
  for (const chart of instances) chart.resize()
}

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('resize', resizeCharts)
  for (const chart of instances) chart.dispose()
  instances.length = 0
})
</script>

<template>
  <Teleport to="body" :disabled="props.embedded">
    <div class="usage-backdrop" :class="{ embedded: props.embedded }" @keydown.esc.stop.prevent="emit('close')" @click.self="emit('close')">
      <section class="usage-panel" :class="{ embedded: props.embedded }" :role="props.embedded ? 'region' : 'dialog'" :aria-modal="props.embedded ? undefined : true" aria-label="Token 用量">
        <header class="usage-head">
          <h2>Token 用量</h2>
          <p class="usage-note">按各模型返回的 usage 累计；输入 tokens 已含缓存命中</p>
          <button v-if="!props.embedded" type="button" class="usage-close" aria-label="关闭" @click="emit('close')">×</button>
        </header>
        <div class="usage-body">
          <div v-if="loading" class="chart-state">用量统计加载中…</div>
          <div v-else-if="!hasSnapshot" class="chart-state">暂无 token 用量数据</div>
          <div v-else class="charts-grid">
            <article class="chart-panel">
              <div :ref="(element) => setChartElement(element, 0)" class="chart"/>
            </article>
            <article class="chart-panel">
              <div :ref="(element) => setChartElement(element, 1)" class="chart"/>
            </article>
            <article class="chart-panel">
              <div :ref="(element) => setChartElement(element, 2)" class="chart"/>
            </article>
            <article class="chart-panel today-panel">
              <p class="today-title">今日用量</p>
              <div class="today-grid">
                <div class="today-item"><span>输入 tokens</span><strong>{{ formatTokens(todayTiles.inputTokens) }}</strong></div>
                <div class="today-item"><span>输出 tokens</span><strong>{{ formatTokens(todayTiles.outputTokens) }}</strong></div>
                <div class="today-item"><span>缓存命中 · {{ formatTokens(todayTiles.cacheReadTokens) }}</span><strong>{{ cacheHitRate }}</strong></div>
                <div class="today-item"><span>请求次数</span><strong>{{ todayTiles.requests }}</strong></div>
                <div class="today-item"><span>活跃模型</span><strong>{{ todayTiles.activeModels }}</strong></div>
              </div>
            </article>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.usage-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  background: var(--dialog-overlay);
}
.usage-backdrop.embedded { position: relative; inset: auto; z-index: auto; display: flex; flex: 1; min-height: 0; background: transparent; }
.usage-panel.embedded { width: 100%; height: 100%; max-width: none; max-height: none; min-width: 0; border: 0; border-radius: 0; padding: 12px; background: var(--sunken); box-shadow: none; }
.usage-panel.embedded .usage-head { align-items: flex-start; flex-direction: column; gap: 6px; }
.usage-panel.embedded .charts-grid { grid-template-columns: minmax(0, 1fr); }
.usage-panel {
  display: flex;
  flex-direction: column;
  width: 760px;
  max-width: calc(100% - 32px);
  max-height: 86vh;
  padding: 18px 20px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.usage-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.usage-head h2 {
  margin: 0;
  color: var(--ink);
  font-size: 15px;
  font-weight: 600;
}
.usage-note {
  flex: 1;
  margin: 0;
  color: var(--ink3);
  font-size: 10px;
}
.usage-close {
  width: 26px;
  height: 26px;
  border-radius: var(--radius-control);
  color: var(--ink3);
  font-size: 18px;
  line-height: 1;
}
.usage-close:hover {
  background: var(--hover);
  color: var(--ink);
}
.usage-body {
  flex: 1;
  min-height: 0;
  margin-top: 12px;
  overflow-y: auto;
}
.chart-state { display: flex; align-items: center; justify-content: center; min-height: 160px; border: 1px dashed var(--line); border-radius: var(--radius-card); color: var(--ink3); font-size: 12px; }
.charts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.chart-panel { min-width: 0; padding: 8px; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--raised); }
.chart { width: 100%; height: 210px; }
.today-panel { display: flex; flex-direction: column; }
.today-title { margin: 6px 0 0 12px; color: var(--heading); font-size: 13px; font-weight: 500; }
.today-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 12px; }
.today-item { display: flex; flex-direction: column; justify-content: center; gap: 4px; padding: 8px 12px; border-radius: var(--radius-control); background: var(--sunken); }
.today-item span { color: var(--ink3); font-size: 10px; }
.today-item strong { color: var(--heading); font-size: 18px; font-weight: 600; }
</style>
