import { readJson, writeJson } from '../storage/json-store'
import { PARALLAX_PATHS } from '../storage/paths'
import type { PanelRecentItems } from '../../shared/types'

const EMPTY: PanelRecentItems = { apps: [], bots: [] }

function normalize(value: unknown): PanelRecentItems {
  if (!value || typeof value !== 'object') return { ...EMPTY }
  const input = value as Partial<PanelRecentItems>
  const list = (items: unknown): string[] =>
    Array.isArray(items)
      ? [...new Set(items.filter((item): item is string => typeof item === 'string' && item.length > 0))].slice(0, 100)
      : []
  return { apps: list(input.apps), bots: list(input.bots) }
}

export async function loadPanelRecentItems(): Promise<PanelRecentItems> {
  return normalize(await readJson<unknown>(PARALLAX_PATHS.panelRecentItemsFile))
}

export async function recordPanelRecentItem(
  kind: keyof PanelRecentItems,
  id: string,
): Promise<PanelRecentItems> {
  const recent = await loadPanelRecentItems()
  recent[kind] = [id, ...recent[kind].filter((item) => item !== id)].slice(0, 100)
  await writeJson(PARALLAX_PATHS.panelRecentItemsFile, recent)
  return recent
}
