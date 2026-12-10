/** 翻译 Bot 的结构化结果校验与展示；模型原始 JSON 不直接给用户看。 */
interface TranslationItem {
  original: string
  translation: string
  sourceLanguage: string
  targetLanguage: string
  definition: string
}

/** 短文本保留原文供对照，长文避免在译文后重复整篇内容。 */
const ORIGINAL_DISPLAY_LIMIT = 200

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`翻译结果缺少 ${field}`)
  return value.trim()
}

function translationItem(value: unknown): TranslationItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('翻译结果项必须是对象')
  const item = value as Record<string, unknown>
  return {
    original: requiredText(item.original, 'original'),
    translation: requiredText(item.translation, 'translation'),
    sourceLanguage: requiredText(item.sourceLanguage, 'sourceLanguage'),
    targetLanguage: requiredText(item.targetLanguage, 'targetLanguage'),
    definition: requiredText(item.definition, 'definition'),
  }
}

export function formatTranslationResult(raw: string): string {
  const trimmed = raw.trim().replaceAll('\r\n', '\n')
  const json = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*\n/i, '').replace(/\n```\s*$/, '')
    : trimmed
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('翻译结果不是有效 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('翻译结果必须是 JSON 对象')
  const results = (parsed as Record<string, unknown>).results
  if (!Array.isArray(results) || results.length === 0) throw new Error('翻译结果缺少非空 results 数组')
  const items = results.slice(0, 3).map(translationItem)
  // 多条结果用紧凑行式：序号与译文同行，原文/语言合并为元信息行，避免序号标题独占一行
  return items.map((item, index) => [
    items.length > 1 ? `**${index + 1} · ${item.translation}**` : `**${item.translation}**`,
    `${Array.from(item.original).length <= ORIGINAL_DISPLAY_LIMIT ? `**原文：** ${item.original} ｜ ` : ''}**语言：** ${item.sourceLanguage} → ${item.targetLanguage}`,
    `**定义：** ${item.definition}`,
  ].join('\n\n')).join('\n\n')
}
