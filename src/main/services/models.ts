import type { ApiProfile } from '../../shared/types'

/**
 * 在线拉取 API 配置的模型列表（对齐 Flutter `fetchPlatformModels`）。
 * 端点为 Chat URL 换 `/models`；认证头按协议（Anthropic x-api-key，其余 Bearer）。
 * 渲染进程不直连外部 HTTP，统一走这里。
 */

const REQUEST_TIMEOUT_MS = 20_000

/** Chat 端点 → 模型列表端点：`…/chat/completions`、`…/messages` 换成 `…/models`。 */
export function modelsUrlFromChatUrl(chatUrl: string): string {
  let url = chatUrl.trim().split('?')[0]
  while (url.endsWith('/')) url = url.slice(0, -1)
  for (const suffix of ['/chat/completions', '/messages']) {
    if (url.endsWith(suffix)) {
      return `${url.slice(0, url.length - suffix.length)}/models`
    }
  }
  return `${url}/models`
}

function authHeaders(profile: ApiProfile): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (!profile.apiKey) return headers
  if (profile.protocol === 'anthropic') {
    headers['x-api-key'] = profile.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers.Authorization = `Bearer ${profile.apiKey}`
  }
  return headers
}

/** 拉取模型 id 列表；网络/HTTP/格式错误向上抛，由渲染层展示文案。 */
export async function fetchModels(profile: ApiProfile): Promise<string[]> {
  const url = modelsUrlFromChatUrl(profile.baseUrl)
  if (!/^https?:\/\//i.test(url)) throw new Error('Chat API 地址无效')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: authHeaders(profile),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const json = (await response.json()) as { data?: unknown }
    if (!Array.isArray(json.data)) throw new Error('响应不是模型列表')
    const ids = json.data
      .map((item) =>
        item !== null && typeof item === 'object'
          ? (item as { id?: unknown }).id
          : null,
      )
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter(Boolean)
    return [...new Set(ids)]
  } finally {
    clearTimeout(timer)
  }
}
