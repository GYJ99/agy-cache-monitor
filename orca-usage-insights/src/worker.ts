import type { OrcaWorkerApi } from 'orca/worker'
import {
  formatShortTokens,
  MultiAgentUsageCollector,
  type AgentId,
  type CollectorPaths,
  type TimeRange,
  type UsageReport,
} from './collector'
import { DailyFxRateProvider, type FxProviderOptions, type FxRateInfo } from './fx'

const STATUS_BAR_ID = 'usage-today'
const DEFAULT_POLL_MS = 30_000

export interface UsageWorkerOptions {
  paths?: CollectorPaths
  fxOptions?: FxProviderOptions
  pollMs?: number
}

function buildStatusText(report: UsageReport): {
  text: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
} {
  const s = report.summary
  const activeNames = [...report.agents]
    .filter((a) => a.processedTokens > 0)
    .sort((a, b) => b.processedTokens - a.processedTokens)
    .slice(0, 3)
    .map((a) => `${a.name} ${formatShortTokens(a.processedTokens)}`)

  const text =
    s.todayTokens > 0
      ? `今日 ${formatShortTokens(s.todayTokens)} · $${s.todayCostUsd.toFixed(2)} / ¥${s.todayCostCny.toFixed(1)}`
      : `全智能体 ${formatShortTokens(s.processedTokens)} · $${s.costUsd.toFixed(2)}`

  const tone = s.todayCostUsd >= 30 ? 'warning' : s.todayTokens > 0 ? 'accent' : 'neutral'
  const fxTag = report.fx.source === 'manual' ? `手动 ${report.usdToCny}` : `实时 ${report.usdToCny}`

  const rawTooltip = [
    `今日: ${formatShortTokens(s.todayTokens)} (${s.todayTurns}轮) · $${s.todayCostUsd.toFixed(2)} / ¥${s.todayCostCny.toFixed(1)}`,
    `区间(${report.range}): ${formatShortTokens(s.processedTokens)} · $${s.costUsd.toFixed(2)} / ¥${s.costCny.toFixed(1)} · 命中${s.cacheHitRate.toFixed(1)}%`,
    `汇率: 1 USD = ${fxTag} · Top: ${activeNames.join(' / ') || '无'}`,
  ].join('\n')
  const tooltip = rawTooltip.length > 240 ? rawTooltip.slice(0, 239) + '…' : rawTooltip

  return { text, tone, tooltip }
}

export function createUsageActivator(options: UsageWorkerOptions = {}) {
  return function activate(orca: OrcaWorkerApi): () => void {
    const collector = new MultiAgentUsageCollector(options.paths)
    const fxProvider = new DailyFxRateProvider(options.fxOptions)

    let lastQuery: { range: TimeRange; agents?: AgentId[]; manualUsdToCny: number | null } = {
      range: 'today',
      manualUsdToCny: null,
    }
    let lastSig = ''
    let inFlight: Promise<UsageReport> | null = null

    const updateStatusBar = async (report: UsageReport): Promise<void> => {
      if (!orca.host.has('statusBar.update')) return
      const sb = buildStatusText(report)
      try {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ID,
          text: sb.text,
          icon: 'bar-chart-3',
          tone: sb.tone,
          tooltip: sb.tooltip,
          visible: true,
        })
      } catch {
        // 无头测试环境静默忽略
      }
    }

    const resolveFx = async (): Promise<FxRateInfo> => {
      if (typeof lastQuery.manualUsdToCny === 'number' && lastQuery.manualUsdToCny > 0) {
        return {
          rate: lastQuery.manualUsdToCny,
          date: new Date().toISOString().slice(0, 10),
          source: 'manual',
          provider: 'manual',
          fetchedAtMs: Date.now(),
        }
      }
      return fxProvider.getRate()
    }

    const executeQuery = async (forceBroadcast: boolean): Promise<UsageReport> => {
      const fx = await resolveFx()
      const rawReport = await collector.buildReport({
        range: lastQuery.range,
        agents: lastQuery.agents,
        usdToCny: fx.rate,
        fx,
      })
      const report = JSON.parse(JSON.stringify(rawReport)) as UsageReport
      const sig = `${report.range}|${report.usdToCny}|${(lastQuery.agents ?? []).join(',')}|${report.summary.processedTokens}|${report.summary.todayTokens}|${report.summary.turns}`
      const changed = sig !== lastSig
      lastSig = sig

      if (changed || forceBroadcast) {
        await updateStatusBar(report)
      }
      if (changed || forceBroadcast) {
        orca.panels.post('usage.updated', report)
      }
      return report
    }

    const runQuery = async (
      input: { range?: TimeRange; agents?: AgentId[]; usdToCny?: number | null } | undefined,
      forceBroadcast: boolean
    ): Promise<UsageReport> => {
      let queryChanged = false
      if (input) {
        if (input.range && input.range !== lastQuery.range) {
          lastQuery.range = input.range
          queryChanged = true
        }
        if ('agents' in input) {
          lastQuery.agents = input.agents
          queryChanged = true
        }
        if ('usdToCny' in input) {
          const nextManual =
            typeof input.usdToCny === 'number' && input.usdToCny > 0 ? input.usdToCny : null
          if (nextManual !== lastQuery.manualUsdToCny) {
            lastQuery.manualUsdToCny = nextManual
            queryChanged = true
          }
        }
      }
      if (inFlight) {
        const res = await inFlight
        if (!queryChanged && !forceBroadcast) return res
      }
      const p = executeQuery(forceBroadcast)
      inFlight = p
      try {
        return await p
      } finally {
        if (inFlight === p) inFlight = null
      }
    }

    orca.panels.handle('usage.report', async (input) => runQuery(input, false))
    orca.panels.handle('usage.refresh', async (input) => runQuery(input, true))

    orca.commands.register('agent-usage-insights.refresh', async () => {
      const report = await runQuery(undefined, true)
      return buildStatusText(report).text
    })

    // 启动即扫描一次更新底部状态栏
    void runQuery(undefined, true)

    const pollMs = options.pollMs ?? DEFAULT_POLL_MS
    const timer =
      pollMs > 0
        ? setInterval(() => {
            void runQuery(undefined, false)
          }, pollMs)
        : null

    return () => {
      if (timer) clearInterval(timer)
    }
  }
}

export default createUsageActivator()
