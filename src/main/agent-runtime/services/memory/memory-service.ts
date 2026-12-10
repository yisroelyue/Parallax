import type { MemoryInput, MemoryItem, MemoryKind } from '../../../../shared/types.js'
import {
  clearAllMemories,
  deleteMemory,
  getMemory,
  insertMemory,
  listMemories,
  newMemoryId,
  updateMemory,
} from './memory-store.js'

/** 近重复阈值：规范化后字符 bigram Jaccard 相似度。 */
const DUPLICATE_THRESHOLD = 0.85

function normalizeContent(content: string): string {
  return content
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function bigrams(value: string): Set<string> {
  const chars = Array.from(value)
  const result = new Set<string>()
  for (let index = 0; index < chars.length - 1; index++) {
    result.add(`${chars[index]}${chars[index + 1]}`)
  }
  if (!result.size && chars.length) result.add(chars[0])
  return result
}

export function contentSimilarity(a: string, b: string): number {
  const left = bigrams(normalizeContent(a))
  const right = bigrams(normalizeContent(b))
  if (!left.size && !right.size) return 1
  if (!left.size || !right.size) return 0
  let intersection = 0
  for (const gram of left) if (right.has(gram)) intersection++
  return intersection / (left.size + right.size - intersection)
}

function isKind(value: unknown): value is MemoryKind {
  return value === 'preference' || value === 'reference'
}

export interface RememberResult {
  item: MemoryItem
  action: 'created' | 'updated' | 'superseded'
}

/**
 * 写入记忆（Agent 工具与用户显式输入共用）：
 * 近重复更新原条目；矛盾通过 supersedes 标记旧条目，不物理删除。
 */
export async function rememberMemory(input: MemoryInput): Promise<RememberResult> {
  const content = input.content.trim()
  if (!content) throw new Error('记忆内容不能为空')
  if (!isKind(input.kind)) throw new Error('记忆类型必须是 preference/reference')

  const active = await listMemories(input.kind)
  let best: { item: MemoryItem; score: number } | null = null
  for (const item of active) {
    const score = contentSimilarity(content, item.content)
    if (!best || score > best.score) best = { item, score }
  }

  const now = new Date().toISOString()
  if (best && best.score >= DUPLICATE_THRESHOLD) {
    const updated = await updateMemory(best.item.id, {
      content,
      sourceSegment: input.sourceSegment ?? best.item.sourceSegment,
    })
    if (updated) return { item: updated, action: 'updated' }
  }

  const supersedes =
    input.supersedes && (await getMemory(input.supersedes)) ? input.supersedes : undefined
  const item: MemoryItem = {
    id: newMemoryId(),
    kind: input.kind,
    content,
    sourceSegment: input.sourceSegment,
    createdAt: now,
    updatedAt: now,
    supersedes,
    status: 'active',
  }
  await insertMemory(item)
  if (supersedes) await updateMemory(supersedes, { status: 'superseded' })
  return { item, action: supersedes ? 'superseded' : 'created' }
}

export async function updateMemoryItem(
  id: string,
  patch: Partial<MemoryInput>,
): Promise<MemoryItem | null> {
  const current = await getMemory(id)
  if (!current) return null
  return updateMemory(id, {
    ...(patch.content !== undefined ? { content: patch.content.trim() } : {}),
    ...(patch.kind !== undefined && isKind(patch.kind) ? { kind: patch.kind } : {}),
    ...(patch.sourceSegment !== undefined ? { sourceSegment: patch.sourceSegment } : {}),
    ...(patch.supersedes !== undefined ? { supersedes: patch.supersedes } : {}),
  })
}

export async function forgetMemory(id: string): Promise<void> {
  await deleteMemory(id)
}

/** 物理清空全部记忆（记忆页「清空全部记忆」与测试隔离共用）。 */
export async function clearMemories(): Promise<void> {
  await clearAllMemories()
}

export { isKind }
export type { MemoryKind }
