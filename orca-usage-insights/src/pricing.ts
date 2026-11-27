/**
 * 模型 API 参考挂牌价与双币种（USD / CNY）折算引擎
 * 单位：美元 / 百万 tokens ($ / 1M tokens)
 */

export interface ModelPrice {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  label: string
}

export const DEFAULT_USD_TO_CNY = 7.25

const PRICE_RULES: Array<{ match: RegExp; price: ModelPrice }> = [
  // Anthropic Claude 系列
  {
    match: /claude.*opus/i,
    price: { input: 15.0, cacheRead: 1.5, cacheWrite: 18.75, output: 75.0, label: 'Claude Opus' },
  },
  {
    match: /claude.*sonnet/i,
    price: { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0, label: 'Claude Sonnet' },
  },
  {
    match: /claude.*haiku/i,
    price: { input: 0.8, cacheRead: 0.08, cacheWrite: 1.0, output: 4.0, label: 'Claude Haiku' },
  },

  // OpenAI GPT / Codex / o-series
  {
    match: /gpt-6|gpt-5\.(4|5|6|7|8|9)|gpt-5-pro/i,
    price: { input: 2.5, cacheRead: 0.25, cacheWrite: 2.5, output: 15.0, label: 'GPT Pro/Codex' },
  },
  {
    match: /gpt-5.*mini|gpt-4o-mini|o4-mini|o3-mini/i,
    price: { input: 0.25, cacheRead: 0.025, cacheWrite: 0.25, output: 2.0, label: 'GPT Mini' },
  },
  {
    match: /gpt-5|codex|o3|o1/i,
    price: { input: 1.75, cacheRead: 0.175, cacheWrite: 1.75, output: 14.0, label: 'GPT/Codex' },
  },
  {
    match: /gpt-4o|gpt-4\.1/i,
    price: { input: 2.0, cacheRead: 0.5, cacheWrite: 2.0, output: 8.0, label: 'GPT-4' },
  },

  // Google Gemini / Antigravity
  {
    match: /gemini.*flash|flash-worker|3\.8-flash|2\.5-flash|2\.0-flash/i,
    price: { input: 0.3, cacheRead: 0.03, cacheWrite: 0.3, output: 2.5, label: 'Gemini Flash' },
  },
  {
    match: /gemini-4|gemini.*pro|neon|hydrogen|argon/i,
    price: { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10.0, label: 'Gemini Pro' },
  },

  // xAI Grok
  {
    match: /grok.*fast|grok.*mini/i,
    price: { input: 0.5, cacheRead: 0.125, cacheWrite: 0.5, output: 2.5, label: 'Grok Fast' },
  },
  {
    match: /grok/i,
    price: { input: 3.0, cacheRead: 0.75, cacheWrite: 3.0, output: 15.0, label: 'Grok' },
  },

  // DeepSeek
  {
    match: /deepseek.*r1|deepseek.*reasoner/i,
    price: { input: 0.55, cacheRead: 0.14, cacheWrite: 0.55, output: 2.19, label: 'DeepSeek R1' },
  },
  {
    match: /deepseek/i,
    price: { input: 0.28, cacheRead: 0.028, cacheWrite: 0.28, output: 0.42, label: 'DeepSeek' },
  },

  // Qwen / MiniMax / Kimi / GLM / Inkling
  {
    match: /qwen/i,
    price: { input: 0.4, cacheRead: 0.04, cacheWrite: 0.4, output: 1.2, label: 'Qwen' },
  },
  {
    match: /minimax/i,
    price: { input: 0.3, cacheRead: 0.03, cacheWrite: 0.3, output: 1.2, label: 'MiniMax' },
  },
  {
    match: /kimi|moonshot/i,
    price: { input: 0.6, cacheRead: 0.15, cacheWrite: 0.6, output: 2.5, label: 'Kimi' },
  },
  {
    match: /glm/i,
    price: { input: 0.5, cacheRead: 0.1, cacheWrite: 0.5, output: 2.0, label: 'GLM' },
  },
  {
    match: /inkling/i,
    price: { input: 0.25, cacheRead: 0.025, cacheWrite: 0.25, output: 0.8, label: 'Inkling' },
  },
]

const FALLBACK_PRICE: ModelPrice = {
  input: 1.5,
  cacheRead: 0.15,
  cacheWrite: 1.5,
  output: 6.0,
  label: 'Standard API',
}

export function resolveModelPrice(model: string): ModelPrice {
  const m = (model || '').trim()
  if (m) {
    for (const rule of PRICE_RULES) {
      if (rule.match.test(m)) return rule.price
    }
  }
  return FALLBACK_PRICE
}

export interface CostBreakdown {
  costUsd: number
  cacheSavingsUsd: number
}

/**
 * 计算单条记录的实际美元花费与缓存节省金额。
 * 若智能体日志自带真实 nativeCostUsd（如 Grok 的 costUsdTicks 或 OpenCode/Pi 的 cost），优先使用。
 */
export function estimateUsageCost(params: {
  model: string
  uncachedInput: number
  cacheRead: number
  cacheWrite: number
  output: number
  nativeCostUsd?: number
}): CostBreakdown {
  const price = resolveModelPrice(params.model)
  const uncached = Math.max(0, params.uncachedInput)
  const cRead = Math.max(0, params.cacheRead)
  const cWrite = Math.max(0, params.cacheWrite)
  const out = Math.max(0, params.output)

  const listCostUsd =
    (uncached * price.input +
      cRead * price.cacheRead +
      cWrite * price.cacheWrite +
      out * price.output) /
    1_000_000

  const costUsd =
    typeof params.nativeCostUsd === 'number' && params.nativeCostUsd > 0
      ? params.nativeCostUsd
      : listCostUsd

  const cacheSavingsUsd = Math.max(0, (cRead * (price.input - price.cacheRead)) / 1_000_000)

  return { costUsd, cacheSavingsUsd }
}
