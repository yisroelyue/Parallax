import type { ApiProtocol } from './types'

export interface PlatformTemplate {
  name: string
  protocol: ApiProtocol
  baseUrl: string
  model: string
  asset: string
}

/** 内置平台模板库，与 Flutter 版 `lib/config/platform.dart` 一致。 */
export const PLATFORM_TEMPLATES: Record<string, PlatformTemplate> = {
  deepseek: {
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
    asset: 'deepseek.png',
  },
  openai: {
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-3.5-turbo',
    asset: 'openai.png',
  },
  anthropic: {
    name: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1/messages',
    model: 'claude-3-haiku-20240307',
    asset: 'anthropic.png',
  },
  doubao: {
    name: '豆包',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    model: 'doubao-lite-32k',
    asset: 'doubao.png',
  },
  mimo: {
    name: '小米 MiMo',
    protocol: 'openai',
    baseUrl: 'https://api.xiaomimimo.com/v1/chat/completions',
    model: 'mimo-mini',
    asset: 'AI.png',
  },
  qwen: {
    name: '通义千问',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-turbo',
    asset: 'AI.png',
  },
  kimi: {
    name: 'Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1/chat/completions',
    model: 'moonshot-v1-8k',
    asset: 'AI.png',
  },
  zhipu: {
    name: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4-flash',
    asset: 'AI.png',
  },
}

export function platformTemplate(key: string): PlatformTemplate {
  return PLATFORM_TEMPLATES[key] ?? PLATFORM_TEMPLATES.deepseek
}
