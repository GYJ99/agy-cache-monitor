/**
 * 每日一次的实时 USD -> CNY 汇率获取与本地文件缓存
 *
 * 策略：
 *   - 每天（按本机自然日 YYYY-MM-DD）最多联网请求一次，结果持久化到 ~/.cache/orca-agent-usage-insights/fx-cache.json。
 *   - 当天命中缓存后 0 网络请求；断网或超时时回退到上次成功缓存的汇率或默认汇率。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_USD_TO_CNY } from './pricing'

export type FxSource = 'live' | 'cache' | 'fallback' | 'manual'

export interface FxRateInfo {
  rate: number
  date: string // YYYY-MM-DD (local)
  source: FxSource
  provider: string
  fetchedAtMs: number
}

interface FxCacheDisk {
  date: string
  rate: number
  provider: string
  fetchedAtMs: number
}

export interface FxProviderOptions {
  cachePath?: string
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>
  timeoutMs?: number
}

function localDateKey(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

export class DailyFxRateProvider {
  private readonly cachePath: string
  private readonly fetcher: (url: string, init?: RequestInit) => Promise<Response>
  private readonly timeoutMs: number
  private memoryCache: FxCacheDisk | null = null
  private inFlight: Promise<FxRateInfo> | null = null

  constructor(options: FxProviderOptions = {}) {
    this.cachePath =
      options.cachePath ??
      join(homedir(), '.cache', 'orca-agent-usage-insights', 'fx-cache.json')
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? 4500
  }

  private readDiskCache(): FxCacheDisk | null {
    if (this.memoryCache) return this.memoryCache
    if (!existsSync(this.cachePath)) return null
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf-8')) as Partial<FxCacheDisk>
      if (
        typeof parsed.date === 'string' &&
        typeof parsed.rate === 'number' &&
        Number.isFinite(parsed.rate) &&
        parsed.rate > 1 &&
        parsed.rate < 20
      ) {
        this.memoryCache = {
          date: parsed.date,
          rate: round4(parsed.rate),
          provider: typeof parsed.provider === 'string' ? parsed.provider : 'cache',
          fetchedAtMs: typeof parsed.fetchedAtMs === 'number' ? parsed.fetchedAtMs : 0,
        }
        return this.memoryCache
      }
    } catch {
      // 缓存损坏时忽略，重新拉取
    }
    return null
  }

  private writeDiskCache(entry: FxCacheDisk): void {
    this.memoryCache = entry
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true })
      writeFileSync(this.cachePath, JSON.stringify(entry, null, 2), 'utf-8')
    } catch {
      // 写盘失败不影响内存缓存使用
    }
  }

  private async fetchOnlineRate(): Promise<{ rate: number; provider: string } | null> {
    const endpoints: Array<{
      name: string
      url: string
      extract: (json: Record<string, unknown>) => number | null
    }> = [
      {
        name: 'open.er-api.com',
        url: 'https://open.er-api.com/v6/latest/USD',
        extract: (j) => {
          const rates = j.rates as Record<string, unknown> | undefined
          const v = Number(rates?.CNY)
          return Number.isFinite(v) && v > 1 && v < 20 ? v : null
        },
      },
      {
        name: 'api.frankfurter.dev',
        url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY',
        extract: (j) => {
          const rates = j.rates as Record<string, unknown> | undefined
          const v = Number(rates?.CNY)
          return Number.isFinite(v) && v > 1 && v < 20 ? v : null
        },
      },
    ]

    for (const ep of endpoints) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const res = await this.fetcher(ep.url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) continue
        const json = (await res.json()) as Record<string, unknown>
        const rate = ep.extract(json)
        if (rate !== null) {
          return { rate: round4(rate), provider: ep.name }
        }
      } catch {
        // 尝试下一个备源
      } finally {
        clearTimeout(timer)
      }
    }
    return null
  }

  /**
   * 获取当日汇率：当天已有本地缓存则零网络请求直接返回；跨天则联网拉取一次并落盘。
   */
  async getRate(nowMs = Date.now()): Promise<FxRateInfo> {
    const today = localDateKey(nowMs)
    const cached = this.readDiskCache()
    if (cached && cached.date === today) {
      return {
        rate: cached.rate,
        date: cached.date,
        source: 'cache',
        provider: cached.provider,
        fetchedAtMs: cached.fetchedAtMs,
      }
    }

    if (this.inFlight) return this.inFlight

    const task = (async (): Promise<FxRateInfo> => {
      const live = await this.fetchOnlineRate()
      if (live) {
        const entry: FxCacheDisk = {
          date: today,
          rate: live.rate,
          provider: live.provider,
          fetchedAtMs: nowMs,
        }
        this.writeDiskCache(entry)
        return {
          rate: entry.rate,
          date: entry.date,
          source: 'live',
          provider: entry.provider,
          fetchedAtMs: entry.fetchedAtMs,
        }
      }

      // 联网失败时优先回退到历史缓存，再兜底默认汇率
      if (cached) {
        return {
          rate: cached.rate,
          date: cached.date,
          source: 'fallback',
          provider: `${cached.provider} (历史缓存)`,
          fetchedAtMs: cached.fetchedAtMs,
        }
      }

      return {
        rate: DEFAULT_USD_TO_CNY,
        date: today,
        source: 'fallback',
        provider: 'default',
        fetchedAtMs: 0,
      }
    })()

    this.inFlight = task
    try {
      return await task
    } finally {
      if (this.inFlight === task) this.inFlight = null
    }
  }
}
