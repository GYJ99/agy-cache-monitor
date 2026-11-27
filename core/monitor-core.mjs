/**
 * Antigravity 上下文与缓存命中监控核心解析引擎（纯本地只读，零第三方依赖）
 *
 * 读取：
 *   ~/.gemini/antigravity-cli/brain/<convId>/.system_generated/logs/transcript.jsonl
 *   ~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
 *
 * 隐私保护：仅提取数值与时间戳元数据（input_tokens / cache_read_tokens / output_tokens / created_at），
 * 不读取也不缓存对话正文内容。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const CACHE_DROP_RETENTION_THRESHOLD = 0.7
const LARGE_SPIKE_TOKENS = 8000
const CONTEXT_WARN_TOKENS = 180000
const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000

/** @typedef {'none' | 'cold-start' | 'model-switch' | 'cache-drop' | 'large-spike'} TurnAlert */

/**
 * 格式化 token 数量为易读短文本（如 21.5k / 1.2M）
 * @param {number} n
 * @returns {string}
 */
export function formatTokens(n) {
  const value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(0)}k`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

/**
 * 格式化百分比
 * @param {number} rate 0~100
 * @returns {string}
 */
export function formatPercent(rate) {
  if (!Number.isFinite(rate)) return '0.0%'
  return `${rate.toFixed(1)}%`
}

/**
 * 格式化时间间隔
 * @param {number} sec
 * @returns {string}
 */
export function formatGap(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0s'
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`
  return `${(sec / 3600).toFixed(1)}h`
}

/**
 * 获取默认的本机 Antigravity brain 目录列表
 * @param {string} [home]
 * @returns {Array<{ dir: string, source: 'CLI/Orca' | 'IDE' }>}
 */
export function getDefaultBrainDirs(home = homedir()) {
  /** @type {Array<{ dir: string, source: 'CLI/Orca' | 'IDE' }>} */
  const candidates = []
  const seen = new Set()

  const add = (dir, source) => {
    if (!dir || seen.has(dir)) return
    if (existsSync(dir)) {
      seen.add(dir)
      candidates.push({ dir, source })
    }
  }

  // 若在 Antigravity Sidecar 环境中运行，优先兼容其所属 appData 目录
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR
  if (execDataDir) {
    for (let d = execDataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue
      const appData = dirname(d)
      const isCli = basename(appData).includes('cli')
      add(join(appData, 'brain'), isCli ? 'CLI/Orca' : 'IDE')
      break
    }
  }

  add(join(home, '.gemini', 'antigravity-cli', 'brain'), 'CLI/Orca')
  add(join(home, '.gemini', 'antigravity', 'brain'), 'IDE')

  return candidates
}

/**
 * 解析单个 transcript.jsonl 的纯文本内容
 * @param {string} content
 * @param {{ id: string, source: 'CLI/Orca' | 'IDE', filePath?: string, fileMtimeMs?: number }} meta
 */
export function parseTranscriptContent(content, meta) {
  const lines = content.split('\n')
  const rawTurns = []

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || !line.includes('"input_tokens"')) continue
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    const fresh = Number(obj.input_tokens) || 0
    const cacheRead = Number(obj.cache_read_tokens) || 0
    if (fresh <= 0 && cacheRead <= 0) continue

    const tsMs = obj.created_at ? Date.parse(obj.created_at) : 0
    rawTurns.push({
      stepIndex: typeof obj.step_index === 'number' ? obj.step_index : rawTurns.length,
      timestampMs: Number.isFinite(tsMs) ? tsMs : 0,
      model: typeof obj.model === 'string' && obj.model ? obj.model : 'unknown',
      freshInputTokens: fresh,
      cacheReadTokens: cacheRead,
      outputTokens: Number(obj.output_tokens) || 0,
    })
  }

  if (rawTurns.length === 0) return null

  const turns = []
  let totalCacheRead = 0
  let totalFreshInput = 0
  let totalOutput = 0
  let nfCacheRead = 0
  let nfFreshInput = 0
  let maxContextTokens = 0
  const alertCounts = { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 }

  for (let i = 0; i < rawTurns.length; i++) {
    const cur = rawTurns[i]
    const totalInput = cur.freshInputTokens + cur.cacheReadTokens
    const hitRate = totalInput > 0 ? (cur.cacheReadTokens / totalInput) * 100 : 0

    let gapSec = 0
    let retentionRate = 100
    /** @type {TurnAlert} */
    let alert = 'none'

    if (i === 0) {
      alert = 'cold-start'
    } else {
      const prev = turns[i - 1]
      gapSec =
        cur.timestampMs > 0 && prev.timestampMs > 0
          ? Math.max(0, (cur.timestampMs - prev.timestampMs) / 1000)
          : 0
      retentionRate =
        prev.totalInputTokens > 0
          ? Math.min(100, (cur.cacheReadTokens / prev.totalInputTokens) * 100)
          : 100

      const isDrop =
        cur.cacheReadTokens === 0 ||
        (prev.totalInputTokens > 5000 &&
          cur.cacheReadTokens / prev.totalInputTokens < CACHE_DROP_RETENTION_THRESHOLD)

      if (cur.model !== prev.model && isDrop) {
        alert = 'model-switch'
        alertCounts.modelSwitch += 1
      } else if (isDrop) {
        alert = 'cache-drop'
        alertCounts.cacheDrop += 1
      } else if (cur.freshInputTokens >= LARGE_SPIKE_TOKENS) {
        alert = 'large-spike'
        alertCounts.largeSpike += 1
      }

      nfCacheRead += cur.cacheReadTokens
      nfFreshInput += cur.freshInputTokens
    }

    totalCacheRead += cur.cacheReadTokens
    totalFreshInput += cur.freshInputTokens
    totalOutput += cur.outputTokens
    if (totalInput > maxContextTokens) maxContextTokens = totalInput

    turns.push({
      turnIndex: i,
      stepIndex: cur.stepIndex,
      timestampMs: cur.timestampMs,
      gapSec: Math.round(gapSec * 10) / 10,
      model: cur.model,
      cacheReadTokens: cur.cacheReadTokens,
      freshInputTokens: cur.freshInputTokens,
      totalInputTokens: totalInput,
      outputTokens: cur.outputTokens,
      hitRate: Math.round(hitRate * 10) / 10,
      retentionRate: Math.round(retentionRate * 10) / 10,
      alert,
    })
  }

  const latestTurn = turns[turns.length - 1]
  const totalAllPrompt = totalCacheRead + totalFreshInput
  const totalNfPrompt = nfCacheRead + nfFreshInput
  const lastUpdatedMs = Math.max(latestTurn.timestampMs || 0, meta.fileMtimeMs || 0)

  return {
    id: meta.id,
    shortId: meta.id.slice(0, 8),
    source: meta.source,
    filePath: meta.filePath || '',
    lastUpdatedMs,
    turnCount: turns.length,
    currentModel: latestTurn.model,
    turn0Tokens: turns[0].totalInputTokens,
    currentContextTokens: latestTurn.totalInputTokens,
    maxContextTokens,
    totalCacheRead,
    totalFreshInput,
    totalOutput,
    overallHitRate: totalAllPrompt > 0 ? Math.round((totalCacheRead / totalAllPrompt) * 1000) / 10 : 0,
    nonFirstHitRate:
      totalNfPrompt > 0
        ? Math.round((nfCacheRead / totalNfPrompt) * 1000) / 10
        : turns.length === 1
          ? 0
          : 100,
    alertCounts,
    latestTurn,
    turns,
  }
}

/**
 * 带文件级 mtime+size 缓存的扫描器，适合高频轮询（零重复解析）
 */
export class TranscriptScanner {
  /**
   * @param {{ brainDirs?: Array<{ dir: string, source: 'CLI/Orca' | 'IDE' }>, maxSessions?: number, maxTurnsPerSession?: number }} [options]
   */
  constructor(options = {}) {
    this.customBrainDirs = options.brainDirs || null
    this.maxSessions = options.maxSessions ?? 30
    this.maxTurnsPerSession = options.maxTurnsPerSession ?? 120
    /** @type {Map<string, { mtimeMs: number, size: number, parsed: ReturnType<typeof parseTranscriptContent> }>} */
    this.cache = new Map()
  }

  /**
   * 扫描所有会话并返回紧凑快照
   * @param {{ selectedSessionId?: string | null, nowMs?: number }} [opts]
   */
  scan(opts = {}) {
    const nowMs = opts.nowMs ?? Date.now()
    const brainDirs = this.customBrainDirs ?? getDefaultBrainDirs()
    const seenPaths = new Set()
    const sessions = []

    for (const { dir, source } of brainDirs) {
      if (!existsSync(dir)) continue
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const convId = entry.name
        const fp = join(dir, convId, '.system_generated', 'logs', 'transcript.jsonl')
        if (!existsSync(fp)) continue
        seenPaths.add(fp)

        let st
        try {
          st = statSync(fp)
        } catch {
          continue
        }

        const cached = this.cache.get(fp)
        let parsed
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          parsed = cached.parsed
        } else {
          try {
            const raw = readFileSync(fp, 'utf-8')
            parsed = parseTranscriptContent(raw, {
              id: convId,
              source,
              filePath: fp,
              fileMtimeMs: st.mtimeMs,
            })
            this.cache.set(fp, { mtimeMs: st.mtimeMs, size: st.size, parsed })
          } catch {
            continue
          }
        }

        if (parsed) sessions.push(parsed)
      }
    }

    // 清理已删除文件的缓存
    for (const key of this.cache.keys()) {
      if (!seenPaths.has(key)) this.cache.delete(key)
    }

    // 按最近更新时间降序
    sessions.sort((a, b) => b.lastUpdatedMs - a.lastUpdatedMs)

    // 计算全局汇总（覆盖所有扫描到的会话）
    let totalTurns = 0
    let nonFirstTurns = 0
    let totalCacheRead = 0
    let totalFreshInput = 0
    let nfCacheRead = 0
    let nfFreshInput = 0
    let totalOutput = 0
    let active24hCount = 0
    const globalAlerts = { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 }

    for (const s of sessions) {
      totalTurns += s.turnCount
      nonFirstTurns += Math.max(0, s.turnCount - 1)
      totalCacheRead += s.totalCacheRead
      totalFreshInput += s.totalFreshInput
      totalOutput += s.totalOutput
      globalAlerts.modelSwitch += s.alertCounts.modelSwitch
      globalAlerts.cacheDrop += s.alertCounts.cacheDrop
      globalAlerts.largeSpike += s.alertCounts.largeSpike
      if (nowMs - s.lastUpdatedMs <= ACTIVE_WINDOW_MS) active24hCount += 1

      for (let i = 1; i < s.turns.length; i++) {
        nfCacheRead += s.turns[i].cacheReadTokens
        nfFreshInput += s.turns[i].freshInputTokens
      }
    }

    const totAll = totalCacheRead + totalFreshInput
    const totNf = nfCacheRead + nfFreshInput
    const trimmedSessions = sessions.slice(0, this.maxSessions)

    const preferredId = opts.selectedSessionId || null
    const selectedFull =
      (preferredId ? trimmedSessions.find((s) => s.id === preferredId) : null) ||
      trimmedSessions[0] ||
      null

    const selectedDetail = selectedFull
      ? {
          ...selectedFull,
          turns: selectedFull.turns.slice(-this.maxTurnsPerSession),
          totalTurnsAvailable: selectedFull.turns.length,
        }
      : null

    // 列表只保留摘要，避免跨进程传输过大
    const sessionSummaries = trimmedSessions.map(({ turns: _turns, ...summary }) => summary)

    return {
      scannedAtMs: nowMs,
      global: {
        sessionCount: sessions.length,
        active24hCount,
        totalTurns,
        nonFirstTurns,
        totalCacheRead,
        totalFreshInput,
        totalOutput,
        overallHitRate: totAll > 0 ? Math.round((totalCacheRead / totAll) * 1000) / 10 : 0,
        nonFirstHitRate: totNf > 0 ? Math.round((nfCacheRead / totNf) * 1000) / 10 : 0,
        alertCounts: globalAlerts,
        latestSessionId: sessionSummaries[0]?.id || null,
      },
      sessions: sessionSummaries,
      selectedSession: selectedDetail,
    }
  }
}

/**
 * 为 Orca 底部状态栏生成紧凑文本、颜色 tone 与详细 tooltip
 * @param {ReturnType<TranscriptScanner['scan']>} snapshot
 */
export function buildStatusBarPayload(snapshot) {
  const latest = snapshot.sessions[0]
  if (!latest) {
    return {
      text: 'AGY: 无会话',
      tone: 'neutral',
      tooltip: '未检测到 Antigravity 会话日志 (~/.gemini/antigravity-cli/brain)',
    }
  }

  const lt = latest.latestTurn
  const hitStr = latest.turnCount > 1 ? formatPercent(lt.hitRate) : '冷启动'
  const ctxStr = formatTokens(latest.currentContextTokens)
  const ioStr = `+${formatTokens(lt.freshInputTokens)}/${formatTokens(lt.outputTokens)}`

  /** @type {'neutral' | 'accent' | 'success' | 'warning' | 'danger'} */
  let tone = 'success'
  if (latest.turnCount === 1) {
    tone = 'accent'
  } else if (lt.alert === 'model-switch' || lt.alert === 'cache-drop' || lt.hitRate < 60) {
    tone = 'danger'
  } else if (
    lt.alert === 'large-spike' ||
    lt.hitRate < 80 ||
    latest.currentContextTokens >= CONTEXT_WARN_TOKENS
  ) {
    tone = 'warning'
  }

  const alertTag =
    lt.alert === 'model-switch'
      ? ' [切模型掉缓存]'
      : lt.alert === 'cache-drop'
        ? ' [缓存骤降]'
        : lt.alert === 'large-spike'
          ? ' [单轮大输入]'
          : ''

  const text = `AGY ${hitStr} · ${ctxStr} · ${ioStr}`
  const tooltip = [
    `会话: ${latest.shortId} (${latest.source}) · 第 ${latest.turnCount} 轮${alertTag}`,
    `最新一轮: 命中 ${formatTokens(lt.cacheReadTokens)} / 新增 ${formatTokens(lt.freshInputTokens)} / 输出 ${formatTokens(lt.outputTokens)} (${hitStr})`,
    `当前上下文: ${formatTokens(latest.currentContextTokens)} (峰值 ${formatTokens(latest.maxContextTokens)})`,
    `本会话非首轮命中率: ${formatPercent(latest.nonFirstHitRate)} · 全局: ${formatPercent(snapshot.global.nonFirstHitRate)}`,
  ].join('\n')

  return { text, tone, tooltip }
}
