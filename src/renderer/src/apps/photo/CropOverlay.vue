<script setup lang="ts">
/*
 * 剪裁交互层：铺满照片显示区（剪裁模式下为变换后满幅），归一化 crop 换算成像素框。
 * 自由比例支持四角 + 四边手柄；锁定比例仅四角（锚定对角缩放），整体可拖动。
 * 数值仍以归一化上报（PhotoCrop）；ratio 也是归一化空间比例（父层按满幅像素换算），
 * 换算只负责显示与指针 delta。
 */
import { computed } from 'vue'
import type { PhotoCrop } from './editor'

const props = defineProps<{
  crop: PhotoCrop
  /** 宽高比（归一化空间 w/h，父层已按满幅像素尺寸换算）；null 为自由比例 */
  ratio: number | null
  /** 照片显示区像素尺寸（指针 delta 与框位置换算用） */
  width: number
  height: number
  /** 满幅真实像素尺寸（chip 标注剪裁输出像素用） */
  pixelWidth: number
  pixelHeight: number
}>()

const emit = defineEmits<{ 'update:crop': [PhotoCrop] }>()

/** 归一化最小边长，防止手柄拖成一条线。 */
const MIN = 0.05

type Handle = 'move' | 'tl' | 'tr' | 'bl' | 'br' | 't' | 'b' | 'l' | 'r'
let drag: { handle: Handle; startX: number; startY: number; base: PhotoCrop } | null = null

const boxStyle = computed(() => ({
  left: `${props.crop.x * props.width}px`,
  top: `${props.crop.y * props.height}px`,
  width: `${props.crop.w * props.width}px`,
  height: `${props.crop.h * props.height}px`,
}))

/** chip 标注当前框的输出像素尺寸；框顶贴容器上沿时收进框内，避免被裁。 */
const chipInside = computed(() => props.crop.y * props.height < 40)
const sizeLabel = computed(
  () =>
    `${Math.round(props.crop.w * props.pixelWidth)} × ${Math.round(props.crop.h * props.pixelHeight)}`,
)

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function onPointerDown(e: PointerEvent, handle: Handle): void {
  try {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  } catch {
    // 合成指针事件（测试驱动）没有活动指针，捕获失败不影响拖拽状态记录
  }
  drag = { handle, startX: e.clientX, startY: e.clientY, base: { ...props.crop } }
  e.preventDefault()
  e.stopPropagation()
}

function onPointerMove(e: PointerEvent): void {
  if (!drag) return
  const dx = (e.clientX - drag.startX) / props.width
  const dy = (e.clientY - drag.startY) / props.height
  const b = drag.base
  let { x, y, w, h } = b
  const handle = drag.handle

  if (handle === 'move') {
    x = clamp(b.x + dx, 0, 1 - b.w)
    y = clamp(b.y + dy, 0, 1 - b.h)
  } else if (props.ratio == null) {
    // 自由比例：各手柄独立伸缩对应边
    if (handle.includes('l')) {
      x = clamp(b.x + dx, 0, b.x + b.w - MIN)
      w = b.x + b.w - x
    }
    if (handle.includes('r')) w = clamp(b.w + dx, MIN, 1 - b.x)
    if (handle.includes('t')) {
      y = clamp(b.y + dy, 0, b.y + b.h - MIN)
      h = b.y + b.h - y
    }
    if (handle.includes('b')) h = clamp(b.h + dy, MIN, 1 - b.y)
  } else {
    // 锁定比例：锚定对角，指针主方向决定尺寸，受容器边界夹取
    const right = handle.includes('r')
    const bottom = handle.includes('b')
    const px = right ? b.x + b.w + dx : b.x + dx
    const anchorX = right ? b.x : b.x + b.w
    const anchorY = bottom ? b.y : b.y + b.h
    let nw = Math.abs(px - anchorX)
    let nh = nw / props.ratio
    const maxW = right ? 1 - anchorX : anchorX
    const maxH = bottom ? 1 - anchorY : anchorY
    if (nw > maxW) {
      nw = maxW
      nh = nw / props.ratio
    }
    if (nh > maxH) {
      nh = maxH
      nw = nh * props.ratio
    }
    nw = Math.max(MIN, nw)
    nh = Math.max(MIN / props.ratio, nh)
    x = right ? anchorX : anchorX - nw
    y = bottom ? anchorY : anchorY - nh
    w = nw
    h = nh
  }
  emit('update:crop', { x, y, w, h })
}

function onPointerUp(): void {
  drag = null
}
</script>

<template>
  <div
    class="crop-layer"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <div class="crop-box" :style="boxStyle">
      <i class="hd tl" @pointerdown.stop="onPointerDown($event, 'tl')" />
      <i class="hd tr" @pointerdown.stop="onPointerDown($event, 'tr')" />
      <i class="hd bl" @pointerdown.stop="onPointerDown($event, 'bl')" />
      <i class="hd br" @pointerdown.stop="onPointerDown($event, 'br')" />
      <template v-if="ratio == null">
        <i class="hd t" @pointerdown.stop="onPointerDown($event, 't')" />
        <i class="hd b" @pointerdown.stop="onPointerDown($event, 'b')" />
        <i class="hd l" @pointerdown.stop="onPointerDown($event, 'l')" />
        <i class="hd r" @pointerdown.stop="onPointerDown($event, 'r')" />
      </template>
      <span class="crop-move" @pointerdown.stop="onPointerDown($event, 'move')" />
      <span class="crop-chip" :class="{ inside: chipInside }">{{ sizeLabel }}</span>
    </div>
  </div>
</template>

<style scoped>
.crop-layer { position: absolute; inset: 0; touch-action: none; }
.crop-box {
  position: absolute;
  box-shadow: 0 0 0 9999px rgba(15, 16, 17, 0.55);
  cursor: grab;
}
/* 三分格线 */
.crop-box::before {
  content: "";
  position: absolute; inset: 0; pointer-events: none;
  background:
    linear-gradient(to right, transparent calc(33.333% - 0.5px), rgba(255,255,255,0.42) calc(33.333% - 0.5px) calc(33.333% + 0.5px), transparent calc(33.333% + 0.5px) calc(66.666% - 0.5px), rgba(255,255,255,0.42) calc(66.666% - 0.5px) calc(66.666% + 0.5px), transparent calc(66.666% + 0.5px)),
    linear-gradient(to bottom, transparent calc(33.333% - 0.5px), rgba(255,255,255,0.42) calc(33.333% - 0.5px) calc(33.333% + 0.5px), transparent calc(33.333% + 0.5px) calc(66.666% - 0.5px), rgba(255,255,255,0.42) calc(66.666% - 0.5px) calc(66.666% + 0.5px), transparent calc(66.666% + 0.5px));
}
/* 整体拖动热区（手柄之外框内区域，垫在格线之上） */
.crop-move { position: absolute; inset: 6px; cursor: grab; }
/* 四角 L 形手柄（白，骑在角上） */
.hd { position: absolute; width: 14px; height: 14px; filter: drop-shadow(0 1px 2px rgba(0,0,0,0.4)); }
.hd.tl { left: -3px; top: -3px; border: 2.5px solid #fff; border-right: 0; border-bottom: 0; cursor: nwse-resize; }
.hd.tr { right: -3px; top: -3px; border: 2.5px solid #fff; border-left: 0; border-bottom: 0; cursor: nesw-resize; }
.hd.bl { left: -3px; bottom: -3px; border: 2.5px solid #fff; border-right: 0; border-top: 0; cursor: nesw-resize; }
.hd.br { right: -3px; bottom: -3px; border: 2.5px solid #fff; border-left: 0; border-top: 0; cursor: nwse-resize; }
/* 四边条手柄（仅自由比例） */
.hd.t { left: 50%; top: -4px; width: 26px; height: 8px; transform: translateX(-50%); border-radius: 4px; background: #fff; cursor: ns-resize; filter: none; }
.hd.b { left: 50%; bottom: -4px; width: 26px; height: 8px; transform: translateX(-50%); border-radius: 4px; background: #fff; cursor: ns-resize; filter: none; }
.hd.l { top: 50%; left: -4px; width: 8px; height: 26px; transform: translateY(-50%); border-radius: 4px; background: #fff; cursor: ew-resize; filter: none; }
.hd.r { top: 50%; right: -4px; width: 8px; height: 26px; transform: translateY(-50%); border-radius: 4px; background: #fff; cursor: ew-resize; filter: none; }
/* 尺寸 chip：默认浮在框顶上方，贴边时收进框内 */
.crop-chip {
  position: absolute; top: -30px; left: 50%; transform: translateX(-50%);
  padding: 3px 10px; border-radius: 6px;
  background: #fff; color: #202020;
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.5px; font-variant-numeric: tabular-nums;
  white-space: nowrap; box-shadow: 0 2px 10px rgba(0,0,0,0.3); pointer-events: none;
}
.crop-chip.inside { top: 8px; }
</style>
