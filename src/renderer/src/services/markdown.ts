/**
 * Markdown 渲染：对齐 Flutter 版 markdown.dart 的展示规格。
 *
 * - 表格：raised 底整表容器 + 圆角 + 表头灰带 + 行间 hairline（无竖线）；
 * - 代码块：顶栏（语言大写标签 + 复制按钮）+ JetBrains Mono + 固定行号列；
 * - 行内代码：灰底 chip；
 * - 链接：点击由 MarkdownView 代理为 openExternal（渲染进程不直接导航）。
 *
 * html:false——markdown-it 会转义正文，v-html 安全。
 */

import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js/lib/common'
import katex from 'katex'
import texmath from 'markdown-it-texmath'

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
})

md.use(texmath, {
  engine: katex,
  delimiters: ['dollars', 'brackets'],
  katexOptions: { throwOnError: false },
})

const escapeHtml = md.utils.escapeHtml

/** mermaid 图型关键字（对齐 Flutter _looksLikeMermaid 的首行启发式）。 */
const MERMAID_HEAD =
  /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|mindmap|timeline|gitGraph|C4Context|C4Container|C4Component|requirementDiagram|block-beta|architecture-beta|packet-beta)\b/

/** 无语言标记的代码块是否疑似 mermaid（看首个非空行）。 */
function looksLikeMermaid(code: string): boolean {
  const firstLine = code.split('\n').find((line) => line.trim())
  return firstLine ? MERMAID_HEAD.test(firstLine.trim()) : false
}

/**
 * 把 highlight.js 输出按行拆开：跨行未闭合的 span 在行尾补 </span>、
 * 行首重开，保证每行都是合法 HTML（行号列依赖逐行元素）。
 */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = []
  const openTags: string[] = []
  let current = ''
  for (const token of html.match(/<[^>]+>|[^<]+/g) ?? []) {
    if (token.startsWith('<')) {
      if (token.startsWith('</')) openTags.pop()
      else if (!token.endsWith('/>') && !/^<(br|img|hr)\b/i.test(token)) openTags.push(token)
      current += token
      continue
    }
    const parts = token.split('\n')
    for (let index = 0; index < parts.length; index++) {
      current += parts[index]
      if (index === parts.length - 1) continue
      current += '</span>'.repeat(openTags.length)
      lines.push(current)
      current = openTags.join('')
    }
  }
  lines.push(current)
  return lines
}

/** fence 渲染：顶栏 + 带行号的代码区；mermaid 块输出容器交由 MarkdownView 渲染。 */
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]
  const code = token.content
  const lang = (token.info || '').trim().split(/\s+/)[0] ?? ''
  const normalizedLang = lang.toLowerCase()
  if (normalizedLang === 'mermaid' || (!normalizedLang && looksLikeMermaid(code))) {
    // 源码做降级内容（渲染失败/未加载 mermaid 时仍可读），成功后由 JS 替换为 SVG
    return (
      `<div class="md-mermaid" data-source="${escapeHtml(code)}">` +
      `<pre class="md-mermaid-src"><code>${escapeHtml(code)}</code></pre>` +
      `</div>\n`
    )
  }
  const known = lang && hljs.getLanguage(lang)
  const highlighted = known
    ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
    : escapeHtml(code)
  const lineHtml = splitHighlightedLines(highlighted)
    .map((line) => `<span class="cl">${line || ' '}</span>`)
    .join('')
  const label = escapeHtml((known ? lang : lang || 'text').toUpperCase())
  return (
    `<div class="md-code">` +
    `<div class="md-code-bar"><span class="md-code-lang">${label}</span>` +
    `<button type="button" class="md-copy" data-code="${escapeHtml(code)}">复制</button></div>` +
    `<pre><code>${lineHtml}</code></pre>` +
    `</div>\n`
  )
}

// 链接统一加类名，MarkdownView 捕获点击走 openExternal
const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('class', 'md-link')
  return defaultLinkOpen(tokens, idx, options, env, self)
}

// 表格外包一层容器：整表圆角 + 独立横向滚动
const defaultTableOpen =
  md.renderer.rules.table_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
  `<div class="md-table">` + defaultTableOpen(tokens, idx, options, env, self)
md.renderer.rules.table_close = () => `</table></div>\n`

/** 渲染 Markdown 文本为 HTML 片段（.md-body 容器样式见 styles/markdown.css）。 */
export function renderMarkdown(text: string): string {
  return md.render(text ?? '')
}
