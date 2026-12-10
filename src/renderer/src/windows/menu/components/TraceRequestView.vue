<script setup lang="ts">
/**
 * 请求体的可读视图：把 OpenAI / Anthropic 两种请求形态拆成
 * 「参数摘要 + 消息列表 + 工具定义」，不用直接读整段 JSON。
 * 轨迹里的请求体已脱敏（无密钥、内联图片只留占位），这里只做展示。
 */
import { computed } from 'vue'
import { toolDisplayName } from '../tool-display'

interface CallView {
  id?: string
  name: string
  args: string
}

interface MessageView {
  role: string
  text: string
  toolCallId?: string
  calls: CallView[]
  images: number
}

interface ToolView {
  name: string
  description: string
  schema: string
}

const props = defineProps<{ body: unknown; model?: string }>()

const ROLE_LABELS: Record<string, string> = {
  system: '系统',
  user: '用户',
  assistant: '助手',
  tool: '工具结果',
}

const body = computed<Record<string, unknown>>(() =>
  props.body && typeof props.body === 'object' ? (props.body as Record<string, unknown>) : {},
)

const messages = computed<unknown[]>(() =>
  Array.isArray(body.value.messages) ? body.value.messages : [],
)

const tools = computed<unknown[]>(() => (Array.isArray(body.value.tools) ? body.value.tools : []))

const systemText = computed(() => {
  const value = body.value.system
  if (typeof value === 'string') return value
  // Anthropic 的 system 也可能是文本块数组
  if (Array.isArray(value)) {
    return value
      .map((block) => (typeof block === 'string' ? block : String((block as { text?: unknown })?.text ?? '')))
      .filter(Boolean)
      .join('\n')
  }
  return ''
})

const summary = computed(() => {
  const parts: string[] = []
  const model = body.value.model
  if (typeof model === 'string' && model) parts.push(model)
  else if (props.model) parts.push(props.model)
  parts.push(`${messages.value.length} 条消息`)
  if (tools.value.length) parts.push(`${tools.value.length} 个工具`)
  const maxTokens = body.value.max_tokens
  if (typeof maxTokens === 'number') parts.push(`max_tokens ${maxTokens}`)
  parts.push(body.value.stream === true ? '流式' : '非流式')
  return parts
})

/** 参数可能是 JSON 字符串（OpenAI function arguments）或对象（Anthropic input） */
function prettyArgs(value: unknown): string {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return String(value)
  }
}

/** 内容块归一：文本合并、工具调用单列、图片只留数量，未知块退回 JSON */
function readContent(content: unknown): { text: string; calls: CallView[]; images: number } {
  const parts: string[] = []
  const calls: CallView[] = []
  let images = 0

  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      parts.push(value)
      return
    }
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (typeof value !== 'object') {
      parts.push(String(value))
      return
    }
    const block = value as Record<string, unknown>
    const type = typeof block.type === 'string' ? block.type : ''
    if ((type === 'text' || type === 'input_text') && typeof block.text === 'string') {
      parts.push(block.text)
      return
    }
    if (type === 'tool_use') {
      calls.push({
        ...(block.id ? { id: String(block.id) } : {}),
        name: String(block.name ?? ''),
        args: prettyArgs(block.input),
      })
      return
    }
    if (type === 'tool_result') {
      walk(block.content)
      return
    }
    if (type === 'image' || type === 'image_url' || type === 'input_image') {
      images += 1
      return
    }
    if (typeof block.text === 'string') {
      parts.push(block.text)
      return
    }
    parts.push(prettyArgs(block))
  }

  walk(content)
  return { text: parts.join('\n'), calls, images }
}

const messageViews = computed<MessageView[]>(() =>
  messages.value.map((raw) => {
    const message = (raw ?? {}) as Record<string, unknown>
    const parsed = readContent(message.content)
    const calls = [...parsed.calls]
    // OpenAI 的工具调用挂在消息的 tool_calls 上，Anthropic 则混在 content 块里
    if (Array.isArray(message.tool_calls)) {
      for (const item of message.tool_calls) {
        const call = item as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
        if (!call?.function) continue
        calls.push({
          ...(call.id ? { id: String(call.id) } : {}),
          name: String(call.function.name ?? ''),
          args: prettyArgs(call.function.arguments),
        })
      }
    }
    return {
      role: typeof message.role === 'string' ? message.role : 'user',
      text: parsed.text,
      ...(typeof message.tool_call_id === 'string' ? { toolCallId: message.tool_call_id } : {}),
      calls,
      images: parsed.images,
    }
  }),
)

const toolViews = computed<ToolView[]>(() =>
  tools.value.map((raw) => {
    const tool = (raw ?? {}) as Record<string, unknown>
    // OpenAI：{ type: 'function', function: { name, description, parameters } }；Anthropic：平铺 name/input_schema
    const fn = (tool.function ?? tool) as Record<string, unknown>
    return {
      name: String(fn.name ?? ''),
      description: String(fn.description ?? ''),
      schema: prettyArgs(fn.parameters ?? fn.input_schema ?? {}),
    }
  }),
)

function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role
}
</script>

<template>
  <div class="req-view">
    <div class="req-summary">
      <span v-for="part in summary" :key="part" class="req-chip">{{ part }}</span>
    </div>

    <section v-if="systemText" class="req-section">
      <p class="req-label">system 前缀</p>
      <p class="req-text req-system">{{ systemText }}</p>
    </section>

    <section v-if="messageViews.length" class="req-section">
      <p class="req-label">消息（{{ messageViews.length }}）</p>
      <div class="req-messages">
        <article v-for="(message, index) in messageViews" :key="index" class="req-message">
          <header class="req-message-head">
            <span class="req-role" :class="`is-${message.role}`">{{ roleLabel(message.role) }}</span>
            <span v-if="message.images" class="req-note">图片 {{ message.images }} 张（已省略）</span>
            <span v-if="message.toolCallId" class="req-note">call {{ message.toolCallId }}</span>
          </header>
          <p v-if="message.text" class="req-text">{{ message.text }}</p>
          <div v-for="(call, callIndex) in message.calls" :key="call.id ?? callIndex" class="req-call">
            <div class="req-call-head">
              <span class="req-call-name">{{ toolDisplayName(call.name) }}</span>
              <code class="req-call-raw">{{ call.name }}</code>
            </div>
            <pre class="req-call-args">{{ call.args }}</pre>
          </div>
        </article>
      </div>
    </section>

    <section v-if="toolViews.length" class="req-section">
      <p class="req-label">工具定义（{{ toolViews.length }}）</p>
      <details v-for="tool in toolViews" :key="tool.name" class="req-tool">
        <summary>
          <code class="req-tool-name">{{ tool.name }}</code>
          <span class="req-tool-desc">{{ tool.description }}</span>
        </summary>
        <pre class="req-call-args">{{ tool.schema }}</pre>
      </details>
    </section>
  </div>
</template>

<style scoped>
.req-view { display: flex; flex-direction: column; gap: 10px; }

.req-summary { display: flex; flex-wrap: wrap; gap: 5px; }
.req-chip {
  padding: 1px 7px;
  border-radius: var(--radius-tag);
  background: var(--hover);
  color: var(--ink2);
  font-size: 10.5px;
  line-height: 1.7;
  word-break: break-all;
}

.req-section { display: flex; flex-direction: column; gap: 5px; }
.req-label { margin: 0; color: var(--ink3); font-size: 10px; }

.req-messages { display: flex; flex-direction: column; gap: 6px; }
.req-message {
  padding: 7px 9px;
  border: 1px solid var(--line-soft);
  border-radius: calc(var(--radius-control) - 2px);
  background: var(--surface);
}
.req-message-head { display: flex; align-items: baseline; gap: 7px; margin-bottom: 4px; }
.req-role {
  flex: none;
  padding: 0 6px;
  border-radius: var(--radius-tag);
  font-size: 10px;
  line-height: 1.7;
}
.req-role.is-system { background: var(--sunken); color: var(--ink3); }
.req-role.is-user { background: var(--accent-soft); color: var(--accent-deep); }
.req-role.is-assistant { background: var(--info-soft); color: var(--info); }
.req-role.is-tool { background: var(--ok-soft); color: var(--ok); }
.req-note { color: var(--ink3); font: 10px var(--font-code); }

.req-text {
  overflow-y: auto;
  max-height: 280px;
  margin: 0;
  color: var(--body);
  font-size: 11.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}
.req-system { max-height: 220px; color: var(--ink2); }

.req-call {
  margin-top: 6px;
  padding: 5px 7px;
  border-radius: calc(var(--radius-control) - 2px);
  background: var(--sunken);
}
.req-call-head { display: flex; align-items: baseline; gap: 6px; }
.req-call-name { color: var(--ink); font-size: 10.5px; font-weight: 600; }
.req-call-raw { color: var(--ink3); font: 10px var(--font-code); }
.req-call-args {
  overflow: auto;
  max-height: 180px;
  margin: 4px 0 0;
  color: var(--ink2);
  font: 10.5px/1.6 var(--font-code);
  white-space: pre-wrap;
  word-break: break-word;
}

.req-tool {
  border: 1px solid var(--line-soft);
  border-radius: calc(var(--radius-control) - 2px);
  background: var(--surface);
}
.req-tool summary {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 8px;
  cursor: pointer;
  list-style: none;
}
.req-tool summary::-webkit-details-marker { display: none; }
.req-tool summary::before {
  content: '▸';
  flex: none;
  color: var(--ink3);
  font-size: 9px;
}
.req-tool[open] summary::before { content: '▾'; }
.req-tool-name { flex: none; color: var(--ink); font: 10.5px var(--font-code); }
.req-tool-desc {
  overflow: hidden;
  color: var(--ink3);
  font-size: 10.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.req-tool .req-call-args { margin: 0 8px 8px; }
</style>
