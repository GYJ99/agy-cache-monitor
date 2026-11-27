import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export type TurnAlert = 'none' | 'cold-start' | 'model-switch' | 'cache-drop' | 'large-spike'
export type AgentKind =
  | 'antigravity'
  | 'codex'
  | 'claude'
  | 'grok'
  | 'devin'
  | 'qoder_cn'
  | 'pi'
  | 'opencode'
  | 'omp'

export type SessionSource =
  | 'Antigravity'
  | 'Antigravity IDE'
  | 'Codex'
  | 'Claude Code'
  | 'Grok'
  | 'Devin'
  | 'Qoder CN'
  | 'Pi'
  | 'OpenCode'
  | 'OMP'

export const AGENT_LABELS: Record<AgentKind, string> = {
  antigravity: 'Antigravity',
  codex: 'Codex',
  claude: 'Claude Code',
  grok: 'Grok',
  devin: 'Devin',
  qoder_cn: 'Qoder CN',
  pi: 'Pi',
  opencode: 'OpenCode',
  omp: 'OMP',
}

export const AGENT_SHORT_LABELS: Record<AgentKind, string> = {
  antigravity: 'AGY',
  codex: 'Codex',
  claude: 'Claude',
  grok: 'Grok',
  devin: 'Devin',
  qoder_cn: 'Qoder',
  pi: 'Pi',
  opencode: 'OpenCode',
  omp: 'OMP',
}

export interface BrainDirSpec {
  dir: string
  source: SessionSource
  agent?: AgentKind
}

export interface MultiAgentMonitorPaths {
  homeDir?: string
  antigravityCliDir?: string
  antigravityIdeDir?: string
  codexDir?: string
  codexRuntimeDir?: string
  claudeDir?: string
  grokDir?: string
  devinDbPath?: string
  qoderCnDir?: string
  piDir?: string
  opencodeDir?: string
  ompDir?: string
}

export interface TurnMetric {
  turnIndex: number
  stepIndex: number
  timestampMs: number
  gapSec: number
  model: string
  cacheReadTokens: number
  freshInputTokens: number
  totalInputTokens: number
  outputTokens: number
  hitRate: number
  retentionRate: number
  durationMs: number | null
  tokensPerSec: number | null
  alert: TurnAlert
}

export interface AlertCounts {
  modelSwitch: number
  cacheDrop: number
  largeSpike: number
}

export interface SessionSummary {
  id: string
  shortId: string
  agent: AgentKind
  agentLabel: string
  title?: string
  source: SessionSource
  filePath?: string
  lastUpdatedMs: number
  turnCount: number
  currentModel: string
  turn0Tokens: number
  currentContextTokens: number
  maxContextTokens: number
  totalCacheRead: number
  totalFreshInput: number
  totalOutput: number
  overallHitRate: number
  nonFirstHitRate: number
  avgTokensPerSec: number | null
  alertCounts: AlertCounts
  latestTurn: TurnMetric
}

export interface FollowContext {
  mode: 'auto' | 'manual'
  activeWorkspaceId: string | null
  activeWorkspaceName: string | null
  activeOrcaSessionId: string | null
  activeProvider: string | null
  matchedConversationId: string | null
  activeTitle: string | null
}

export interface SessionDetail extends SessionSummary {
  turns: TurnMetric[]
  totalTurnsAvailable: number
}

export interface GlobalSummary {
  sessionCount: number
  active24hCount: number
  totalTurns: number
  nonFirstTurns: number
  totalCacheRead: number
  totalFreshInput: number
  totalOutput: number
  overallHitRate: number
  nonFirstHitRate: number
  alertCounts: AlertCounts
  latestSessionId: string | null
}

export interface MonitorSnapshot {
  scannedAtMs: number
  global: GlobalSummary
  sessions: SessionSummary[]
  selectedSession: SessionDetail | null
  followContext?: FollowContext
}

export interface StatusBarPayload {
  text: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
}

const CACHE_DROP_RETENTION_THRESHOLD = 0.7
const LARGE_SPIKE_TOKENS = 8000
const CONTEXT_WARN_TOKENS = 180000
const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000
const MIN_VALID_DURATION_MS = 150
const MAX_VALID_DURATION_MS = 300_000

export function formatTokens(n: number): string {
  const value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(0)}k`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

export function formatPercent(rate: number): string {
  if (!Number.isFinite(rate)) return '0.0%'
  return `${rate.toFixed(1)}%`
}

export function formatGap(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s'
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`
  return `${(sec / 3600).toFixed(1)}h`
}

export function formatSpeed(tps: number | null | undefined): string {
  if (typeof tps !== 'number' || !Number.isFinite(tps) || tps <= 0) return '-'
  if (tps >= 100) return `${Math.round(tps)} t/s`
  return `${tps.toFixed(1)} t/s`
}

function parseTsMs(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string' && raw) {
    const p = Date.parse(raw)
    if (Number.isFinite(p) && p > 0) return p
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n)
  }
  return fallback
}

function calcSpeed(outputTokens: number, durationMs: number | null, nativeTps?: number | null): {
  durationMs: number | null
  tokensPerSec: number | null
} {
  if (typeof nativeTps === 'number' && Number.isFinite(nativeTps) && nativeTps > 0 && nativeTps < 5000) {
    return {
      durationMs: durationMs && durationMs > 0 ? Math.round(durationMs) : null,
      tokensPerSec: Math.round(nativeTps * 10) / 10,
    }
  }
  if (
    outputTokens > 0 &&
    typeof durationMs === 'number' &&
    Number.isFinite(durationMs) &&
    durationMs >= MIN_VALID_DURATION_MS &&
    durationMs <= MAX_VALID_DURATION_MS
  ) {
    const tps = outputTokens / (durationMs / 1000)
    if (tps > 0 && tps < 5000) {
      return {
        durationMs: Math.round(durationMs),
        tokensPerSec: Math.round(tps * 10) / 10,
      }
    }
  }
  return {
    durationMs: durationMs && durationMs > 0 ? Math.round(durationMs) : null,
    tokensPerSec: null,
  }
}

interface RawTurnInput {
  stepIndex: number
  timestampMs: number
  model: string
  freshInputTokens: number
  cacheReadTokens: number
  outputTokens: number
  durationMs: number | null
  nativeTps?: number | null
}

interface ParsedSession extends SessionSummary {
  turns: TurnMetric[]
}

function finalizeParsedSession(
  rawTurns: RawTurnInput[],
  meta: {
    id: string
    agent: AgentKind
    source: SessionSource
    filePath?: string
    fileMtimeMs?: number
    title?: string
  }
): ParsedSession | null {
  if (rawTurns.length === 0) return null

  const turns: TurnMetric[] = []
  let totalCacheRead = 0
  let totalFreshInput = 0
  let totalOutput = 0
  let nfCacheRead = 0
  let nfFreshInput = 0
  let maxContextTokens = 0
  let speedSum = 0
  let speedCount = 0
  const alertCounts: AlertCounts = { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 }

  for (let i = 0; i < rawTurns.length; i++) {
    const cur = rawTurns[i]
    const totalInput = cur.freshInputTokens + cur.cacheReadTokens
    const hitRate = totalInput > 0 ? (cur.cacheReadTokens / totalInput) * 100 : 0

    let gapSec = 0
    let retentionRate = 100
    let alert: TurnAlert = 'none'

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

    const { durationMs, tokensPerSec } = calcSpeed(cur.outputTokens, cur.durationMs, cur.nativeTps)
    if (tokensPerSec !== null) {
      speedSum += tokensPerSec
      speedCount += 1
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
      durationMs,
      tokensPerSec,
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
    agent: meta.agent,
    agentLabel: AGENT_LABELS[meta.agent],
    ...(meta.title ? { title: meta.title } : {}),
    source: meta.source,
    ...(meta.filePath ? { filePath: meta.filePath } : {}),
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
    avgTokensPerSec: speedCount > 0 ? Math.round((speedSum / speedCount) * 10) / 10 : null,
    alertCounts,
    latestTurn,
    turns,
  }
}

// ---------- 各智能体逐轮解析器（含每轮速度） ----------

export function parseTranscriptContent(
  content: string,
  meta: { id: string; source: SessionSource; filePath?: string; fileMtimeMs?: number }
): ParsedSession | null {
  // 解析所有 step 以便通过下一条 step 时间戳精准估算 PLANNER_RESPONSE 耗时
  const allSteps: Array<{ obj: Record<string, unknown>; tsMs: number }> = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      allSteps.push({ obj, tsMs: parseTsMs(obj.created_at, 0) })
    } catch {
      continue
    }
  }

  const rawTurns: RawTurnInput[] = []
  for (let idx = 0; idx < allSteps.length; idx++) {
    const { obj, tsMs } = allSteps[idx]
    const fresh = Number(obj.input_tokens) || 0
    const cacheRead = Number(obj.cache_read_tokens) || 0
    if (fresh <= 0 && cacheRead <= 0) continue

    // Antigravity 的 created_at 是步骤开始时间，用紧邻的下一个步骤时间差估算生成耗时
    let durationMs: number | null = null
    const nextStep = allSteps[idx + 1]
    if (nextStep && tsMs > 0 && nextStep.tsMs > tsMs) {
      const diff = nextStep.tsMs - tsMs
      if (diff >= MIN_VALID_DURATION_MS && diff <= MAX_VALID_DURATION_MS) {
        durationMs = diff
      }
    }

    rawTurns.push({
      stepIndex: typeof obj.step_index === 'number' ? obj.step_index : rawTurns.length,
      timestampMs: tsMs,
      model: typeof obj.model === 'string' && obj.model ? obj.model : 'antigravity',
      freshInputTokens: fresh,
      cacheReadTokens: cacheRead,
      outputTokens: Number(obj.output_tokens) || 0,
      durationMs,
    })
  }

  return finalizeParsedSession(rawTurns, {
    ...meta,
    agent: 'antigravity',
  })
}

function parseCodexSessionContent(
  content: string,
  meta: { id: string; filePath: string; fileMtimeMs: number }
): ParsedSession | null {
  const rawTurns: RawTurnInput[] = []
  let currentModel = 'codex'
  let prevTotalIn = 0
  let prevTotalCached = 0
  let prevTotalOut = 0
  let lastTriggerTs = 0

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const tsMs = parseTsMs(obj.timestamp, 0)
    const payload = obj.payload as Record<string, unknown> | undefined
    if (!payload) continue

    if (obj.type === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) currentModel = payload.model
      if (tsMs > 0) lastTriggerTs = tsMs
      continue
    }
    if (obj.type === 'response_item' && tsMs > 0) {
      if (payload.type === 'function_call_output' || payload.role === 'user') {
        lastTriggerTs = tsMs
      }
      continue
    }

    if (payload.type !== 'token_count') continue
    const info = payload.info as Record<string, unknown> | undefined
    if (!info) continue

    const tot = info.total_token_usage as Record<string, unknown> | undefined
    const last = info.last_token_usage as Record<string, unknown> | undefined

    let deltaIn = 0
    let deltaCached = 0
    let deltaOut = 0

    if (tot && typeof tot === 'object') {
      const tIn = Number(tot.input_tokens) || 0
      const tCached = Number(tot.cached_input_tokens) || 0
      const tOut = Number(tot.output_tokens) || 0
      if (tIn === prevTotalIn && tCached === prevTotalCached && tOut === prevTotalOut) continue
      if (tIn >= prevTotalIn && tOut >= prevTotalOut) {
        deltaIn = tIn - prevTotalIn
        deltaCached = Math.max(0, tCached - prevTotalCached)
        deltaOut = tOut - prevTotalOut
      } else if (last) {
        deltaIn = Number(last.input_tokens) || 0
        deltaCached = Number(last.cached_input_tokens) || 0
        deltaOut = Number(last.output_tokens) || 0
      }
      prevTotalIn = tIn
      prevTotalCached = tCached
      prevTotalOut = tOut
    } else if (last) {
      deltaIn = Number(last.input_tokens) || 0
      deltaCached = Number(last.cached_input_tokens) || 0
      deltaOut = Number(last.output_tokens) || 0
    }

    if (deltaIn + deltaOut <= 0) continue
    const durationMs =
      lastTriggerTs > 0 && tsMs > lastTriggerTs && tsMs - lastTriggerTs <= MAX_VALID_DURATION_MS
        ? tsMs - lastTriggerTs
        : null
    if (tsMs > 0) lastTriggerTs = tsMs

    rawTurns.push({
      stepIndex: rawTurns.length,
      timestampMs: tsMs || meta.fileMtimeMs,
      model: currentModel,
      freshInputTokens: Math.max(0, deltaIn - deltaCached),
      cacheReadTokens: deltaCached,
      outputTokens: deltaOut,
      durationMs,
    })
  }

  return finalizeParsedSession(rawTurns, {
    id: meta.id,
    agent: 'codex',
    source: 'Codex',
    filePath: meta.filePath,
    fileMtimeMs: meta.fileMtimeMs,
  })
}

function parseClaudeOrQoderContent(
  content: string,
  meta: { id: string; agent: 'claude' | 'qoder_cn'; filePath: string; fileMtimeMs: number }
): ParsedSession | null {
  const byKey = new Map<string, RawTurnInput>()
  let lastTriggerTs = 0
  let seq = 0

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const tsMs = parseTsMs(obj.timestamp ?? obj.ts, 0)
    if (obj.type === 'user' || obj.type === 'tool_result') {
      if (tsMs > 0) lastTriggerTs = tsMs
      continue
    }

    const msg = obj.message as Record<string, unknown> | undefined
    const usage = (msg?.usage ?? obj.usage) as Record<string, unknown> | undefined
    if (!usage) continue
    const fresh = Number(usage.input_tokens) || 0
    const cRead = Number(usage.cache_read_input_tokens) || 0
    const out = Number(usage.output_tokens) || 0
    if (fresh + cRead + out <= 0) continue

    const model =
      (typeof msg?.model === 'string' && msg.model) ||
      (typeof obj.model === 'string' && obj.model) ||
      meta.agent
    if (model === '<synthetic>') continue

    const key =
      (typeof msg?.id === 'string' && msg.id) ||
      (typeof obj.requestId === 'string' && obj.requestId) ||
      `seq-${seq++}`

    const nativeDur = Number(obj.duration_ms ?? msg?.durationMs) || 0
    const durationMs =
      nativeDur > 0
        ? nativeDur
        : lastTriggerTs > 0 && tsMs > lastTriggerTs && tsMs - lastTriggerTs <= MAX_VALID_DURATION_MS
          ? tsMs - lastTriggerTs
          : null

    const turn: RawTurnInput = {
      stepIndex: seq,
      timestampMs: tsMs || meta.fileMtimeMs,
      model,
      freshInputTokens: fresh,
      cacheReadTokens: cRead,
      outputTokens: out,
      durationMs,
    }
    const existing = byKey.get(key)
    if (!existing || turn.outputTokens >= existing.outputTokens) {
      byKey.set(key, turn)
    }
  }

  return finalizeParsedSession(Array.from(byKey.values()), {
    id: meta.id,
    agent: meta.agent,
    source: meta.agent === 'claude' ? 'Claude Code' : 'Qoder CN',
    filePath: meta.filePath,
    fileMtimeMs: meta.fileMtimeMs,
  })
}

function parseGrokUpdatesContent(
  content: string,
  meta: { id: string; filePath: string; fileMtimeMs: number }
): ParsedSession | null {
  const rawTurns: RawTurnInput[] = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || !line.includes('"turn_completed"') || !line.includes('"usage"')) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const params = obj.params as Record<string, unknown> | undefined
    const update = params?.update as Record<string, unknown> | undefined
    const usage = update?.usage as Record<string, unknown> | undefined
    if (!usage) continue

    const totalIn = Number(usage.inputTokens) || 0
    const cRead = Number(usage.cachedReadTokens) || 0
    const out = Number(usage.outputTokens) || 0
    if (totalIn + out <= 0) continue

    const modelUsage = usage.modelUsage as Record<string, unknown> | undefined
    const firstModel = modelUsage ? Object.keys(modelUsage)[0] : 'grok'
    const apiDurationMs = Number(usage.apiDurationMs) || 0

    rawTurns.push({
      stepIndex: rawTurns.length,
      timestampMs: parseTsMs(obj.timestamp, meta.fileMtimeMs),
      model: firstModel || 'grok',
      freshInputTokens: Math.max(0, totalIn - cRead),
      cacheReadTokens: cRead,
      outputTokens: out,
      durationMs: apiDurationMs > 0 ? apiDurationMs : null,
    })
  }

  return finalizeParsedSession(rawTurns, {
    id: meta.id,
    agent: 'grok',
    source: 'Grok',
    filePath: meta.filePath,
    fileMtimeMs: meta.fileMtimeMs,
  })
}

function parsePiOrOmpContent(
  content: string,
  meta: { id: string; agent: 'pi' | 'omp'; filePath: string; fileMtimeMs: number }
): ParsedSession | null {
  const rawTurns: RawTurnInput[] = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || !line.includes('"usage"')) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const msg = obj.message as Record<string, unknown> | undefined
    if (!msg || msg.role !== 'assistant') continue
    const usage = msg.usage as Record<string, unknown> | undefined
    if (!usage) continue

    const fresh = Number(usage.input) || 0
    const cRead = Number(usage.cacheRead) || 0
    const out = (Number(usage.output) || 0) + (Number(usage.reasoning) || 0)
    if (fresh + cRead + out <= 0) continue

    const dur = Number(msg.durationMs) || 0
    rawTurns.push({
      stepIndex: rawTurns.length,
      timestampMs: parseTsMs(obj.timestamp ?? msg.timestamp, meta.fileMtimeMs),
      model: typeof msg.model === 'string' && msg.model ? msg.model : meta.agent,
      freshInputTokens: fresh,
      cacheReadTokens: cRead,
      outputTokens: out,
      durationMs: dur > 0 ? dur : null,
    })
  }

  return finalizeParsedSession(rawTurns, {
    id: meta.id,
    agent: meta.agent,
    source: meta.agent === 'pi' ? 'Pi' : 'OMP',
    filePath: meta.filePath,
    fileMtimeMs: meta.fileMtimeMs,
  })
}

// ---------- SQLite 辅助（Devin + OpenCode） ----------

type DatabaseSyncCtor = new (
  location: string,
  options?: { readOnly?: boolean }
) => {
  prepare(sql: string): {
    all(...params: unknown[]): Array<Record<string, unknown>>
    get(...params: unknown[]): Record<string, unknown> | undefined
  }
  close(): void
}

let cachedDatabaseSync: DatabaseSyncCtor | null | undefined

async function getDatabaseSync(): Promise<DatabaseSyncCtor | null> {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync
  try {
    const mod = (await import('node:sqlite')) as unknown as { DatabaseSync?: DatabaseSyncCtor }
    cachedDatabaseSync = mod.DatabaseSync ?? null
  } catch {
    cachedDatabaseSync = null
  }
  return cachedDatabaseSync
}

async function scanDevinSessions(
  dbPath: string,
  limit = 10,
  targetSessionId?: string
): Promise<ParsedSession[]> {
  if (!existsSync(dbPath)) return []
  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return []

  const results: ParsedSession[] = []
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const sessRows = targetSessionId
      ? db
          .prepare(`SELECT id, title, model, last_activity_at FROM sessions WHERE id = ? LIMIT 1`)
          .all(targetSessionId)
      : db
          .prepare(`SELECT id, title, model, last_activity_at FROM sessions ORDER BY last_activity_at DESC LIMIT ?`)
          .all(limit)

    for (const sr of sessRows) {
      const sid = typeof sr.id === 'string' ? sr.id : ''
      if (!sid) continue
      const title = typeof sr.title === 'string' && sr.title.trim() ? sr.title.trim() : undefined
      const fallbackModel = typeof sr.model === 'string' && sr.model ? sr.model : 'devin'
      const lastActMs = parseTsMs(sr.last_activity_at, Date.now())

      const msgRows = db
        .prepare(
          `SELECT node_id, created_at, chat_message FROM message_nodes
           WHERE session_id = ? AND chat_message LIKE '%"role":"assistant"%' AND chat_message LIKE '%"input_tokens"%'
           ORDER BY row_id ASC`
        )
        .all(sid)

      const rawTurns: RawTurnInput[] = []
      for (const mr of msgRows) {
        if (typeof mr.chat_message !== 'string') continue
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(mr.chat_message) as Record<string, unknown>
        } catch {
          continue
        }
        const meta = msg.metadata as Record<string, unknown> | undefined
        const metrics = meta?.metrics as Record<string, unknown> | undefined
        if (!metrics) continue
        const fresh = Number(metrics.input_tokens) || 0
        const cRead = Number(metrics.cache_read_tokens) || 0
        const out = Number(metrics.output_tokens) || 0
        if (fresh + cRead + out <= 0) continue

        const totalTimeMs = Number(metrics.total_time_ms) || 0
        const nativeTps = Number(metrics.tokens_per_sec) || 0

        rawTurns.push({
          stepIndex: typeof mr.node_id === 'number' ? mr.node_id : rawTurns.length,
          timestampMs: parseTsMs(meta?.created_at ?? mr.created_at, lastActMs),
          model:
            (typeof meta?.generation_model === 'string' && meta.generation_model) || fallbackModel,
          freshInputTokens: fresh,
          cacheReadTokens: cRead,
          outputTokens: out,
          durationMs: totalTimeMs > 0 ? totalTimeMs : null,
          nativeTps: nativeTps > 0 ? nativeTps : null,
        })
      }

      const parsed = finalizeParsedSession(rawTurns, {
        id: sid,
        agent: 'devin',
        source: 'Devin',
        filePath: dbPath,
        fileMtimeMs: lastActMs,
        title,
      })
      if (parsed) results.push(parsed)
    }
  } catch {
    // ignore
  } finally {
    db.close()
  }
  return results
}

async function scanOpenCodeSessions(
  dbPath: string,
  limit = 10,
  targetSessionId?: string
): Promise<ParsedSession[]> {
  if (!existsSync(dbPath)) return []
  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return []

  const results: ParsedSession[] = []
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    // 只取最近更新的 N 个 session，避免扫 667MB 全表；按需定向查询单会话
    const sessRows = targetSessionId
      ? db
          .prepare(`SELECT id, title, time_updated FROM session WHERE id = ? LIMIT 1`)
          .all(targetSessionId)
      : db
          .prepare(`SELECT id, title, time_updated FROM session ORDER BY time_updated DESC LIMIT ?`)
          .all(limit)

    for (const sr of sessRows) {
      const sid = typeof sr.id === 'string' ? sr.id : ''
      if (!sid) continue
      const title = typeof sr.title === 'string' && sr.title.trim() ? sr.title.trim() : undefined
      const updMs = parseTsMs(sr.time_updated, Date.now())

      const msgRows = db
        .prepare(
          `SELECT time_created, data FROM message
           WHERE session_id = ? AND data LIKE '%"role":"assistant"%' AND data LIKE '%"tokens"%'
           ORDER BY time_created ASC`
        )
        .all(sid)

      const rawTurns: RawTurnInput[] = []
      for (const mr of msgRows) {
        if (typeof mr.data !== 'string') continue
        let data: Record<string, unknown>
        try {
          data = JSON.parse(mr.data) as Record<string, unknown>
        } catch {
          continue
        }
        if (data.role !== 'assistant') continue
        const tokens = data.tokens as Record<string, unknown> | undefined
        if (!tokens) continue
        const cache = tokens.cache as Record<string, unknown> | undefined
        const fresh = Number(tokens.input) || 0
        const cRead = Number(cache?.read) || 0
        const out = (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0)
        if (fresh + cRead + out <= 0) continue

        const timeObj = data.time as Record<string, unknown> | undefined
        const createdMs = parseTsMs(timeObj?.created ?? mr.time_created, updMs)
        const completedMs = parseTsMs(timeObj?.completed, 0)
        const dur = completedMs > createdMs ? completedMs - createdMs : null

        rawTurns.push({
          stepIndex: rawTurns.length,
          timestampMs: createdMs,
          model: (typeof data.modelID === 'string' && data.modelID) || 'opencode',
          freshInputTokens: fresh,
          cacheReadTokens: cRead,
          outputTokens: out,
          durationMs: dur,
        })
      }

      const parsed = finalizeParsedSession(rawTurns, {
        id: sid,
        agent: 'opencode',
        source: 'OpenCode',
        filePath: dbPath,
        fileMtimeMs: updMs,
        title,
      })
      if (parsed) results.push(parsed)
    }
  } catch {
    // ignore
  } finally {
    db.close()
  }
  return results
}

function collectRecentFiles(
  rootDir: string,
  predicate: (name: string) => boolean,
  maxDepth: number,
  maxCount: number
): Array<{ path: string; mtimeMs: number; size: number }> {
  if (!rootDir || !existsSync(rootDir)) return []
  const found: Array<{ path: string; mtimeMs: number; size: number }> = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }]

  while (stack.length > 0) {
    const cur = stack.pop()!
    let entries
    try {
      entries = readdirSync(cur.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'cache') continue
      const full = join(cur.dir, ent.name)
      if (ent.isDirectory()) {
        if (cur.depth < maxDepth) stack.push({ dir: full, depth: cur.depth + 1 })
      } else if (ent.isFile() && predicate(ent.name)) {
        try {
          const st = statSync(full)
          found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size })
        } catch {
          continue
        }
      }
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.slice(0, maxCount)
}

function findMatchingFileInDir(
  rootDir: string,
  predicate: (fullPath: string, name: string) => boolean,
  maxDepth: number
): { path: string; mtimeMs: number; size: number } | null {
  if (!rootDir || !existsSync(rootDir)) return null
  let best: { path: string; mtimeMs: number; size: number } | null = null
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }]

  while (stack.length > 0) {
    const cur = stack.pop()!
    let entries
    try {
      entries = readdirSync(cur.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'cache') continue
      const full = join(cur.dir, ent.name)
      if (ent.isDirectory()) {
        if (cur.depth < maxDepth) stack.push({ dir: full, depth: cur.depth + 1 })
      } else if (ent.isFile() && predicate(full, ent.name)) {
        try {
          const st = statSync(full)
          if (!best || st.mtimeMs > best.mtimeMs) {
            best = { path: full, mtimeMs: st.mtimeMs, size: st.size }
          }
        } catch {
          continue
        }
      }
    }
  }
  return best
}

function matchesSessionCandidate(s: Pick<SessionSummary, 'id' | 'filePath'>, candidate: string): boolean {
  if (!candidate) return false
  return (
    s.id === candidate ||
    s.filePath === candidate ||
    (candidate.length >= 8 && s.id.includes(candidate)) ||
    (s.id.length >= 8 && candidate.includes(s.id))
  )
}

export function getDefaultBrainDirs(home = homedir()): BrainDirSpec[] {
  const candidates: BrainDirSpec[] = []
  const seen = new Set<string>()
  const add = (dir: string, source: SessionSource) => {
    if (!dir || seen.has(dir)) return
    if (existsSync(dir)) {
      seen.add(dir)
      candidates.push({ dir, source, agent: 'antigravity' })
    }
  }

  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR
  if (execDataDir) {
    for (let d = execDataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue
      const appData = dirname(d)
      const isCli = basename(appData).includes('cli')
      add(join(appData, 'brain'), isCli ? 'Antigravity' : 'Antigravity IDE')
      break
    }
  }
  add(join(home, '.gemini', 'antigravity-cli', 'brain'), 'Antigravity')
  add(join(home, '.gemini', 'antigravity', 'brain'), 'Antigravity IDE')
  return candidates
}

/**
 * 多智能体增量扫描器（每个智能体仅取最近活跃的 N 个会话 + mtime/size 缓存，毫秒级响应）
 */
export class TranscriptScanner {
  private readonly customBrainDirs: BrainDirSpec[] | null
  private readonly paths: Required<MultiAgentMonitorPaths>
  private readonly maxSessions: number
  private readonly maxTurnsPerSession: number
  private readonly perAgentLimit: number
  private readonly fileCache = new Map<
    string,
    { mtimeMs: number; size: number; parsed: ParsedSession | null }
  >()
  private readonly sqliteCache = new Map<
    string,
    { mtimeMs: number; size: number; sessions: ParsedSession[] }
  >()

  constructor(
    options: {
      brainDirs?: BrainDirSpec[]
      paths?: MultiAgentMonitorPaths
      maxSessions?: number
      maxTurnsPerSession?: number
      perAgentLimit?: number
    } = {}
  ) {
    this.customBrainDirs = options.brainDirs ?? null
    const home = options.paths?.homeDir ?? homedir()
    this.paths = {
      homeDir: home,
      antigravityCliDir: options.paths?.antigravityCliDir ?? join(home, '.gemini', 'antigravity-cli', 'brain'),
      antigravityIdeDir: options.paths?.antigravityIdeDir ?? join(home, '.gemini', 'antigravity', 'brain'),
      codexDir: options.paths?.codexDir ?? join(home, '.codex', 'sessions'),
      codexRuntimeDir:
        options.paths?.codexRuntimeDir ??
        join(home, 'Library', 'Application Support', 'Orca', 'codex-runtime-home', 'home', 'sessions'),
      claudeDir: options.paths?.claudeDir ?? join(home, '.claude', 'projects'),
      grokDir: options.paths?.grokDir ?? join(home, '.grok', 'sessions'),
      devinDbPath: options.paths?.devinDbPath ?? join(home, '.local', 'share', 'devin', 'cli', 'sessions.db'),
      qoderCnDir: options.paths?.qoderCnDir ?? join(home, '.qoder-cn', 'projects'),
      piDir: options.paths?.piDir ?? join(home, '.pi', 'agent', 'sessions'),
      opencodeDir: options.paths?.opencodeDir ?? join(home, '.local', 'share', 'opencode'),
      ompDir: options.paths?.ompDir ?? join(home, '.omp'),
    }
    this.maxSessions = options.maxSessions ?? 50
    this.maxTurnsPerSession = options.maxTurnsPerSession ?? 120
    this.perAgentLimit = options.perAgentLimit ?? 12
  }

  private readCachedFile(
    fp: string,
    mtimeMs: number,
    size: number,
    parser: (content: string) => ParsedSession | null
  ): ParsedSession | null {
    const hit = this.fileCache.get(fp)
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.parsed
    try {
      const raw = readFileSync(fp, 'utf-8')
      const parsed = parser(raw)
      this.fileCache.set(fp, { mtimeMs, size, parsed })
      return parsed
    } catch {
      return null
    }
  }

  private parseSingleFileByHint(fp: string, activeProvider?: string | null): ParsedSession | null {
    if (!fp || !existsSync(fp)) return null
    let st
    try {
      st = statSync(fp)
      if (!st.isFile()) return null
    } catch {
      return null
    }
    const lowerPath = fp.toLowerCase()
    const prov = (activeProvider ?? '').toLowerCase()
    const fileName = basename(fp)

    if (fileName === 'transcript.jsonl' || prov.includes('antigravity') || lowerPath.includes('antigravity')) {
      const source: SessionSource = lowerPath.includes('antigravity-cli') ? 'Antigravity' : 'Antigravity IDE'
      const parts = fp.split('/')
      const sysIdx = parts.lastIndexOf('.system_generated')
      const sid = sysIdx > 0 ? parts[sysIdx - 1] : basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parseTranscriptContent(raw, { id: sid, source, filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (fileName === 'updates.jsonl' || prov.includes('grok') || lowerPath.includes('/.grok/')) {
      const parts = fp.split('/')
      const sid = parts[parts.length - 2] || basename(fp)
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parseGrokUpdatesContent(raw, { id: sid, filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (prov === 'pi' || lowerPath.includes('/.pi/')) {
      const sid = basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parsePiOrOmpContent(raw, { id: sid, agent: 'pi', filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (prov === 'omp' || lowerPath.includes('/.omp/')) {
      const sid = basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parsePiOrOmpContent(raw, { id: sid, agent: 'omp', filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (
      prov.includes('codex') ||
      lowerPath.includes('/.codex/') ||
      lowerPath.includes('codex-runtime-home')
    ) {
      const sid = basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parseCodexSessionContent(raw, { id: sid, filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (prov.includes('qoder') || lowerPath.includes('/.qoder-cn/')) {
      const sid = basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parseClaudeOrQoderContent(raw, { id: sid, agent: 'qoder_cn', filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    if (prov.includes('claude') || lowerPath.includes('/.claude/')) {
      const sid = basename(fp, '.jsonl')
      return this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
        parseClaudeOrQoderContent(raw, { id: sid, agent: 'claude', filePath: fp, fileMtimeMs: st.mtimeMs })
      )
    }
    return null
  }

  private async loadTargetedSession(
    candidateIds: string[],
    activeProvider?: string | null
  ): Promise<ParsedSession | null> {
    const prov = (activeProvider ?? '').toLowerCase()

    // 1. 若候选本身就是本地文件路径（如 Pi 的 adopted_native_id），直接按路径读取
    for (const cid of candidateIds) {
      if (!cid || !cid.startsWith('/')) continue
      const parsed = this.parseSingleFileByHint(cid, activeProvider)
      if (parsed) return parsed
    }

    if (this.customBrainDirs) {
      for (const cid of candidateIds) {
        if (!cid || cid.includes('/')) continue
        for (const { dir, source } of this.customBrainDirs) {
          const fp = join(dir, cid, '.system_generated', 'logs', 'transcript.jsonl')
          if (!existsSync(fp)) continue
          try {
            const st = statSync(fp)
            const parsed = this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
              parseTranscriptContent(raw, { id: cid, source, filePath: fp, fileMtimeMs: st.mtimeMs })
            )
            if (parsed) return parsed
          } catch {
            continue
          }
        }
      }
      return null
    }

    const matchProv = (keywords: string[]) => !prov || keywords.some((k) => prov.includes(k))

    for (const cid of candidateIds) {
      if (!cid || cid.length < 6) continue

      // 2. Antigravity 直接 O(1) 路径查找
      if (matchProv(['antigravity', 'agy']) && !cid.includes('/')) {
        for (const [dir, source] of [
          [this.paths.antigravityCliDir, 'Antigravity'],
          [this.paths.antigravityIdeDir, 'Antigravity IDE'],
        ] as const) {
          const fp = join(dir, cid, '.system_generated', 'logs', 'transcript.jsonl')
          if (!existsSync(fp)) continue
          try {
            const st = statSync(fp)
            const parsed = this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
              parseTranscriptContent(raw, { id: cid, source, filePath: fp, fileMtimeMs: st.mtimeMs })
            )
            if (parsed) return parsed
          } catch {
            continue
          }
        }
      }

      // 3. Codex（同时检索 ~/.codex/sessions 与 Orca codex-runtime-home）
      if (matchProv(['codex'])) {
        for (const dir of [this.paths.codexDir, this.paths.codexRuntimeDir]) {
          const f = findMatchingFileInDir(dir, (_full, name) => name.endsWith('.jsonl') && name.includes(cid), 5)
          if (f) {
            const sid = basename(f.path, '.jsonl')
            const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
              parseCodexSessionContent(raw, { id: sid, filePath: f.path, fileMtimeMs: f.mtimeMs })
            )
            if (parsed) return parsed
          }
        }
      }

      // 4. Pi / OMP
      if (matchProv(['pi'])) {
        const f = findMatchingFileInDir(
          this.paths.piDir,
          (full, name) => name.endsWith('.jsonl') && (full === cid || name.includes(cid)),
          4
        )
        if (f) {
          const sid = basename(f.path, '.jsonl')
          const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parsePiOrOmpContent(raw, { id: sid, agent: 'pi', filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (parsed) return parsed
        }
      }
      if (matchProv(['omp'])) {
        const f = findMatchingFileInDir(
          this.paths.ompDir,
          (full, name) => name.endsWith('.jsonl') && (full === cid || name.includes(cid)),
          4
        )
        if (f) {
          const sid = basename(f.path, '.jsonl')
          const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parsePiOrOmpContent(raw, { id: sid, agent: 'omp', filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (parsed) return parsed
        }
      }

      // 5. Grok
      if (matchProv(['grok'])) {
        const f = findMatchingFileInDir(
          this.paths.grokDir,
          (full, name) => name === 'updates.jsonl' && full.includes(cid),
          4
        )
        if (f) {
          const parts = f.path.split('/')
          const sid = parts[parts.length - 2] || basename(f.path)
          const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parseGrokUpdatesContent(raw, { id: sid, filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (parsed) return parsed
        }
      }

      // 6. Claude Code / Qoder CN
      if (matchProv(['claude'])) {
        const f = findMatchingFileInDir(
          this.paths.claudeDir,
          (_full, name) => name.endsWith('.jsonl') && name.includes(cid),
          4
        )
        if (f) {
          const sid = basename(f.path, '.jsonl')
          const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parseClaudeOrQoderContent(raw, { id: sid, agent: 'claude', filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (parsed) return parsed
        }
      }
      if (matchProv(['qoder'])) {
        const f = findMatchingFileInDir(
          this.paths.qoderCnDir,
          (_full, name) => name.endsWith('.jsonl') && name.includes(cid),
          3
        )
        if (f) {
          const sid = basename(f.path, '.jsonl')
          const parsed = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parseClaudeOrQoderContent(raw, { id: sid, agent: 'qoder_cn', filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (parsed) return parsed
        }
      }

      // 7. Devin SQLite 定向查询
      if (matchProv(['devin'])) {
        const list = await scanDevinSessions(this.paths.devinDbPath, 1, cid)
        if (list[0]) return list[0]
      }

      // 8. OpenCode SQLite 定向查询
      if (matchProv(['opencode'])) {
        const ocDb = join(this.paths.opencodeDir, 'opencode.db')
        const list = await scanOpenCodeSessions(ocDb, 1, cid)
        if (list[0]) return list[0]
      }
    }

    return null
  }

  async scan(
    opts: {
      selectedSessionId?: string | null
      matchNativeIds?: string[]
      activeProvider?: string | null
      agentFilter?: AgentKind | 'all'
      nowMs?: number
    } = {}
  ): Promise<MonitorSnapshot> {
    const nowMs = opts.nowMs ?? Date.now()
    const sessions: ParsedSession[] = []

    // 1. Antigravity（支持测试传入 customBrainDirs，此时仅扫 customBrainDirs 保持测试隔离）
    if (this.customBrainDirs) {
      for (const { dir, source } of this.customBrainDirs) {
        if (!existsSync(dir)) continue
        let entries
        try {
          entries = readdirSync(dir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const ent of entries) {
          if (!ent.isDirectory()) continue
          const fp = join(dir, ent.name, '.system_generated', 'logs', 'transcript.jsonl')
          if (!existsSync(fp)) continue
          try {
            const st = statSync(fp)
            const p = this.readCachedFile(fp, st.mtimeMs, st.size, (raw) =>
              parseTranscriptContent(raw, {
                id: ent.name,
                source,
                filePath: fp,
                fileMtimeMs: st.mtimeMs,
              })
            )
            if (p) sessions.push(p)
          } catch {
            continue
          }
        }
      }
    } else {
      // 1a. Antigravity CLI/Orca & IDE
      for (const [dir, source] of [
        [this.paths.antigravityCliDir, 'Antigravity'],
        [this.paths.antigravityIdeDir, 'Antigravity IDE'],
      ] as const) {
        if (!existsSync(dir)) continue
        let entries
        try {
          entries = readdirSync(dir, { withFileTypes: true })
        } catch {
          continue
        }
        const candidates: Array<{ id: string; fp: string; mtimeMs: number; size: number }> = []
        for (const ent of entries) {
          if (!ent.isDirectory()) continue
          const fp = join(dir, ent.name, '.system_generated', 'logs', 'transcript.jsonl')
          if (!existsSync(fp)) continue
          try {
            const st = statSync(fp)
            candidates.push({ id: ent.name, fp, mtimeMs: st.mtimeMs, size: st.size })
          } catch {
            continue
          }
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
        for (const c of candidates.slice(0, this.perAgentLimit)) {
          const p = this.readCachedFile(c.fp, c.mtimeMs, c.size, (raw) =>
            parseTranscriptContent(raw, {
              id: c.id,
              source,
              filePath: c.fp,
              fileMtimeMs: c.mtimeMs,
            })
          )
          if (p) sessions.push(p)
        }
      }

      // 2. Codex（同时扫描 ~/.codex/sessions 与 Orca 托管的 codex-runtime-home/home/sessions）
      const codexFiles = [
        ...collectRecentFiles(this.paths.codexDir, (n) => n.endsWith('.jsonl'), 5, this.perAgentLimit),
        ...collectRecentFiles(this.paths.codexRuntimeDir, (n) => n.endsWith('.jsonl'), 5, this.perAgentLimit),
      ]
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      const seenCodex = new Set<string>()
      let codexCount = 0
      for (const f of codexFiles) {
        if (codexCount >= this.perAgentLimit) break
        const sid = basename(f.path, '.jsonl')
        if (seenCodex.has(sid)) continue
        seenCodex.add(sid)
        const p = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
          parseCodexSessionContent(raw, { id: sid, filePath: f.path, fileMtimeMs: f.mtimeMs })
        )
        if (p) {
          sessions.push(p)
          codexCount += 1
        }
      }

      // 3. Claude Code
      for (const f of collectRecentFiles(this.paths.claudeDir, (n) => n.endsWith('.jsonl'), 4, this.perAgentLimit)) {
        const sid = basename(f.path, '.jsonl')
        const p = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
          parseClaudeOrQoderContent(raw, {
            id: sid,
            agent: 'claude',
            filePath: f.path,
            fileMtimeMs: f.mtimeMs,
          })
        )
        if (p) sessions.push(p)
      }

      // 4. Grok
      for (const f of collectRecentFiles(this.paths.grokDir, (n) => n === 'updates.jsonl', 4, this.perAgentLimit)) {
        const parts = f.path.split('/')
        const sid = parts[parts.length - 2] || basename(f.path)
        const p = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
          parseGrokUpdatesContent(raw, { id: sid, filePath: f.path, fileMtimeMs: f.mtimeMs })
        )
        if (p) sessions.push(p)
      }

      // 5. Qoder CN
      for (const f of collectRecentFiles(this.paths.qoderCnDir, (n) => n.endsWith('.jsonl'), 3, this.perAgentLimit)) {
        const sid = basename(f.path, '.jsonl')
        const p = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
          parseClaudeOrQoderContent(raw, {
            id: sid,
            agent: 'qoder_cn',
            filePath: f.path,
            fileMtimeMs: f.mtimeMs,
          })
        )
        if (p) sessions.push(p)
      }

      // 6. Pi & 7. OMP
      for (const [dir, agent] of [
        [this.paths.piDir, 'pi'],
        [this.paths.ompDir, 'omp'],
      ] as const) {
        for (const f of collectRecentFiles(dir, (n) => n.endsWith('.jsonl'), 4, this.perAgentLimit)) {
          const sid = basename(f.path, '.jsonl')
          const p = this.readCachedFile(f.path, f.mtimeMs, f.size, (raw) =>
            parsePiOrOmpContent(raw, { id: sid, agent, filePath: f.path, fileMtimeMs: f.mtimeMs })
          )
          if (p) sessions.push(p)
        }
      }

      // 8. Devin (SQLite，带 mtime 缓存)
      if (existsSync(this.paths.devinDbPath)) {
        try {
          const st = statSync(this.paths.devinDbPath)
          const hit = this.sqliteCache.get(this.paths.devinDbPath)
          if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            sessions.push(...hit.sessions)
          } else {
            const devinList = await scanDevinSessions(this.paths.devinDbPath, this.perAgentLimit)
            this.sqliteCache.set(this.paths.devinDbPath, {
              mtimeMs: st.mtimeMs,
              size: st.size,
              sessions: devinList,
            })
            sessions.push(...devinList)
          }
        } catch {
          // ignore
        }
      }

      // 9. OpenCode (SQLite，仅取最近 N 个会话 + mtime 缓存)
      const ocDb = join(this.paths.opencodeDir, 'opencode.db')
      if (existsSync(ocDb)) {
        try {
          const st = statSync(ocDb)
          const hit = this.sqliteCache.get(ocDb)
          if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            sessions.push(...hit.sessions)
          } else {
            const ocList = await scanOpenCodeSessions(ocDb, this.perAgentLimit)
            this.sqliteCache.set(ocDb, { mtimeMs: st.mtimeMs, size: st.size, sessions: ocList })
            sessions.push(...ocList)
          }
        } catch {
          // ignore
        }
      }
    }

    sessions.sort((a, b) => b.lastUpdatedMs - a.lastUpdatedMs)

    // 在应用全局 maxSessions 截断前，先确保当前聚焦窗口的会话（哪怕早于前 12 条）被按需加载进来
    let targetedSession: ParsedSession | null = null
    if (!opts.selectedSessionId && opts.matchNativeIds && opts.matchNativeIds.length > 0) {
      let existingHit: ParsedSession | null = null
      for (const candidate of opts.matchNativeIds) {
        if (!candidate) continue
        const hit = sessions.find((s) => matchesSessionCandidate(s, candidate))
        if (hit) {
          existingHit = hit
          break
        }
      }
      if (!existingHit) {
        const loaded = await this.loadTargetedSession(opts.matchNativeIds, opts.activeProvider)
        if (loaded) {
          targetedSession = loaded
          if (!sessions.some((s) => s.id === loaded.id)) {
            sessions.push(loaded)
            sessions.sort((a, b) => b.lastUpdatedMs - a.lastUpdatedMs)
          }
        }
      } else {
        targetedSession = existingHit
      }
    }

    const filtered =
      opts.agentFilter && opts.agentFilter !== 'all'
        ? sessions.filter((s) => s.agent === opts.agentFilter)
        : sessions

    // 计算汇总（基于全部扫描到的会话）
    let totalTurns = 0
    let nonFirstTurns = 0
    let totalCacheRead = 0
    let totalFreshInput = 0
    let nfCacheRead = 0
    let nfFreshInput = 0
    let totalOutput = 0
    let active24hCount = 0
    const globalAlerts: AlertCounts = { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 }

    for (const s of filtered) {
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
    const trimmed = filtered.slice(0, this.maxSessions)

    // 匹配选中的会话（支持精确 ID、文件路径、UUID 子串及按需定向加载的老会话）
    let selectedFull: ParsedSession | null = null
    if (opts.selectedSessionId) {
      selectedFull = filtered.find((s) => s.id === opts.selectedSessionId) ?? null
    }
    if (!selectedFull && targetedSession) {
      if (!opts.agentFilter || opts.agentFilter === 'all' || targetedSession.agent === opts.agentFilter) {
        selectedFull = targetedSession
      }
    }
    if (!selectedFull && opts.matchNativeIds && opts.matchNativeIds.length > 0) {
      for (const candidate of opts.matchNativeIds) {
        if (!candidate) continue
        const hit = filtered.find((s) => matchesSessionCandidate(s, candidate))
        if (hit) {
          selectedFull = hit
          break
        }
      }
    }
    if (!selectedFull) {
      selectedFull = trimmed[0] ?? null
    }

    // 确保选中的老会话也在下拉列表中（否则 Select 组件会找不到对应 option）
    if (selectedFull && !trimmed.some((s) => s.id === selectedFull!.id)) {
      trimmed.unshift(selectedFull)
      if (trimmed.length > this.maxSessions) {
        trimmed.pop()
      }
    }

    const selectedDetail: SessionDetail | null = selectedFull
      ? {
          ...selectedFull,
          turns: selectedFull.turns.slice(-this.maxTurnsPerSession),
          totalTurnsAvailable: selectedFull.turns.length,
        }
      : null

    const sessionSummaries: SessionSummary[] = trimmed.map(({ turns: _turns, ...summary }) => summary)

    return {
      scannedAtMs: nowMs,
      global: {
        sessionCount: filtered.length,
        active24hCount,
        totalTurns,
        nonFirstTurns,
        totalCacheRead,
        totalFreshInput,
        totalOutput,
        overallHitRate: totAll > 0 ? Math.round((totalCacheRead / totAll) * 1000) / 10 : 0,
        nonFirstHitRate: totNf > 0 ? Math.round((nfCacheRead / totNf) * 1000) / 10 : 0,
        alertCounts: globalAlerts,
        latestSessionId: sessionSummaries[0]?.id ?? null,
      },
      sessions: sessionSummaries,
      selectedSession: selectedDetail,
    }
  }
}

export function buildStatusBarPayload(snapshot: MonitorSnapshot): StatusBarPayload {
  const target = snapshot.selectedSession ?? snapshot.sessions[0]
  if (!target) {
    return {
      text: '缓存监控: 无会话',
      tone: 'neutral',
      tooltip: '未检测到本地编程智能体会话日志',
    }
  }

  const lt = target.latestTurn
  const prefix = AGENT_SHORT_LABELS[target.agent] || 'AI'
  const hitStr = target.turnCount > 1 ? formatPercent(lt.hitRate) : '冷启动'
  const ctxStr = formatTokens(target.currentContextTokens)
  const spdStr = lt.tokensPerSec ? ` · ${formatSpeed(lt.tokensPerSec)}` : ''

  let tone: StatusBarPayload['tone'] = 'success'
  if (target.turnCount === 1) {
    tone = 'accent'
  } else if (lt.alert === 'model-switch' || lt.alert === 'cache-drop' || lt.hitRate < 60) {
    tone = 'danger'
  } else if (
    lt.alert === 'large-spike' ||
    lt.hitRate < 80 ||
    target.currentContextTokens >= CONTEXT_WARN_TOKENS
  ) {
    tone = 'warning'
  }

  const label = target.title ? `${target.title.slice(0, 18)} (${target.shortId})` : target.shortId
  const text = `${prefix} ${hitStr} · ${ctxStr}${spdStr}`
  const rawTooltip = [
    `[${target.agentLabel}] ${label} · 第 ${target.turnCount} 轮`,
    `本轮: 命中 ${formatTokens(lt.cacheReadTokens)} / 新增 ${formatTokens(lt.freshInputTokens)} / 输出 ${formatTokens(lt.outputTokens)} · 速度 ${formatSpeed(lt.tokensPerSec)}`,
    `上下文: ${formatTokens(target.currentContextTokens)} (峰值 ${formatTokens(target.maxContextTokens)}) · 会话命中 ${formatPercent(target.nonFirstHitRate)}`,
  ].join('\n')
  const tooltip = rawTooltip.length > 240 ? `${rawTooltip.slice(0, 239)}…` : rawTooltip

  return { text, tone, tooltip }
}
