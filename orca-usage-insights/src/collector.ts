/**
 * 多编程智能体本地用量与费用统一采集器（纯本地只读，零第三方依赖）
 *
 * 覆盖：Claude Code / Codex / Antigravity / Grok / Devin / Qoder CN / Pi / OpenCode / Cursor / OMP
 * 隐私保证：仅提取时间戳、模型名与 token/cost 数值，不保存也不返回任何对话正文或密钥。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { DEFAULT_USD_TO_CNY, estimateUsageCost } from './pricing'
import type { FxRateInfo } from './fx'

export type AgentId =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'grok'
  | 'devin'
  | 'qoder_cn'
  | 'pi'
  | 'opencode'
  | 'cursor'
  | 'omp'

export type TimeRange = 'today' | '7d' | '30d' | 'all'

export interface AgentMeta {
  id: AgentId
  name: string
  color: string
  sourceHint: string
}

export const AGENT_METAS: readonly AgentMeta[] = [
  { id: 'claude', name: 'Claude Code', color: '#f97316', sourceHint: '~/.claude/projects' },
  { id: 'codex', name: 'Codex', color: '#3b82f6', sourceHint: '~/.codex/sessions' },
  { id: 'antigravity', name: 'Antigravity', color: '#8b5cf6', sourceHint: '~/.gemini/antigravity*/brain' },
  { id: 'grok', name: 'Grok', color: '#06b6d4', sourceHint: '~/.grok/sessions' },
  { id: 'devin', name: 'Devin', color: '#10b981', sourceHint: '~/.local/share/devin/cli/sessions.db' },
  { id: 'qoder_cn', name: 'Qoder CN', color: '#ec4899', sourceHint: '~/.qoder-cn/projects' },
  { id: 'pi', name: 'Pi', color: '#eab308', sourceHint: '~/.pi/agent/sessions' },
  { id: 'opencode', name: 'OpenCode', color: '#14b8a6', sourceHint: '~/.local/share/opencode/opencode.db' },
  { id: 'cursor', name: 'Cursor', color: '#a855f7', sourceHint: 'Cursor globalStorage/state.vscdb' },
  { id: 'omp', name: 'OMP', color: '#64748b', sourceHint: '~/.omp' },
]

export const AGENT_META_MAP: Record<AgentId, AgentMeta> = Object.fromEntries(
  AGENT_METAS.map((m) => [m.id, m])
) as Record<AgentId, AgentMeta>

export interface UsageEvent {
  agent: AgentId
  sessionId: string
  timestampMs: number
  model: string
  uncachedInput: number
  cacheRead: number
  cacheWrite: number
  output: number
  turns: number
  nativeCostUsd?: number
}

export interface AgentBucket {
  id: AgentId
  name: string
  color: string
  sourceHint: string
  detected: boolean
  tokenTrackingNote?: string
  sessions: number
  turns: number
  processedTokens: number
  uncachedInput: number
  cacheRead: number
  cacheWrite: number
  output: number
  cacheHitRate: number
  costUsd: number
  costCny: number
  cacheSavingsUsd: number
  cacheSavingsCny: number
  sharePct: number
}

export interface ModelBucket {
  model: string
  agent: AgentId
  agentName: string
  turns: number
  processedTokens: number
  uncachedInput: number
  cacheRead: number
  output: number
  cacheHitRate: number
  costUsd: number
  costCny: number
}

export interface DailyPoint {
  date: string // YYYY-MM-DD (local)
  totalTokens: number
  totalCostUsd: number
  totalCostCny: number
  cacheHitRate: number
  turns: number
  byAgentTokens: Partial<Record<AgentId, number>>
  byAgentCostUsd: Partial<Record<AgentId, number>>
}

export interface AgentFilterChip {
  id: AgentId
  name: string
  color: string
  sourceHint: string
  detected: boolean
  tokenTrackingNote?: string
  rangeTokens: number
  rangeCostUsd: number
  rangeCostCny: number
}

export interface UsageReport {
  scannedAtMs: number
  range: TimeRange
  usdToCny: number
  fx: FxRateInfo
  selectedAgents: AgentId[]
  filterChips: AgentFilterChip[]
  summary: {
    processedTokens: number
    uncachedInput: number
    cacheRead: number
    cacheWrite: number
    output: number
    cacheHitRate: number
    costUsd: number
    costCny: number
    cacheSavingsUsd: number
    cacheSavingsCny: number
    sessions: number
    turns: number
    todayTokens: number
    todayCostUsd: number
    todayCostCny: number
    todayTurns: number
    currentStreakDays: number
    longestStreakDays: number
  }
  agents: AgentBucket[]
  models: ModelBucket[]
  daily: DailyPoint[]
}

export interface CollectorPaths {
  homeDir?: string
  claudeDir?: string
  codexDir?: string
  antigravityCliDir?: string
  antigravityIdeDir?: string
  grokDir?: string
  devinDbPath?: string
  qoderCnDir?: string
  piDir?: string
  opencodeDir?: string
  cursorVscdbPath?: string
  ompDir?: string
}

// ---------- 工具函数 ----------

function localDateKey(tsMs: number): string {
  const d = new Date(tsMs)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function startOfLocalDayMs(nowMs: number, offsetDays = 0): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + offsetDays)
  return d.getTime()
}

function parseTimestampMs(raw: unknown, fallbackMs = 0): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // 小于 1e12 视为秒级时间戳
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string' && raw) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
    const num = Number(raw)
    if (Number.isFinite(num) && num > 0) return num < 1e12 ? Math.round(num * 1000) : Math.round(num)
  }
  return fallbackMs
}

function walkFiles(dir: string, predicate: (name: string) => boolean, maxDepth = 5): string[] {
  const results: string[] = []
  if (!dir || !existsSync(dir)) return results

  const stack: Array<{ path: string; depth: number }> = [{ path: dir, depth: 0 }]
  while (stack.length > 0) {
    const cur = stack.pop()!
    let entries
    try {
      entries = readdirSync(cur.path, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'cache') continue
      const full = join(cur.path, ent.name)
      if (ent.isDirectory()) {
        if (cur.depth < maxDepth) stack.push({ path: full, depth: cur.depth + 1 })
      } else if (ent.isFile() && predicate(ent.name)) {
        results.push(full)
      }
    }
  }
  return results
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

// 懒加载 Node 内置 sqlite（Node 22.5+ 原生支持，零外部依赖）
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

// ---------- 各智能体单文件解析器 ----------

function parseClaudeOrQoderJsonl(
  content: string,
  agent: 'claude' | 'qoder_cn',
  sessionId: string,
  fallbackMs: number
): UsageEvent[] {
  const byKey = new Map<string, UsageEvent>()
  let seq = 0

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
    const usage = (msg?.usage ?? obj.usage) as Record<string, unknown> | undefined
    if (!usage || typeof usage !== 'object') continue

    const uncached = Number(usage.input_tokens) || 0
    const cacheRead = Number(usage.cache_read_input_tokens) || 0
    const cacheWrite = Number(usage.cache_creation_input_tokens) || 0
    const output = Number(usage.output_tokens) || 0
    if (uncached + cacheRead + cacheWrite + output <= 0) continue

    const model =
      (typeof msg?.model === 'string' && msg.model) ||
      (typeof obj.model === 'string' && obj.model) ||
      'unknown'
    if (model === '<synthetic>') continue

    const dedupKey =
      (typeof msg?.id === 'string' && msg.id) ||
      (typeof obj.requestId === 'string' && obj.requestId) ||
      (typeof usage.request_id === 'string' && usage.request_id) ||
      `seq-${seq++}`

    const tsMs = parseTimestampMs(obj.timestamp ?? obj.ts, fallbackMs)
    const ev: UsageEvent = {
      agent,
      sessionId,
      timestampMs: tsMs,
      model,
      uncachedInput: uncached,
      cacheRead,
      cacheWrite,
      output,
      turns: 1,
    }

    // 流式分片取 token 总量最大的最终一条
    const existing = byKey.get(dedupKey)
    if (
      !existing ||
      ev.uncachedInput + ev.cacheRead + ev.output >=
        existing.uncachedInput + existing.cacheRead + existing.output
    ) {
      byKey.set(dedupKey, ev)
    }
  }

  return Array.from(byKey.values())
}

function parseCodexJsonl(content: string, sessionId: string, fallbackMs: number): UsageEvent[] {
  const events: UsageEvent[] = []
  let currentModel = 'codex'
  let prevTotalIn = 0
  let prevTotalCached = 0
  let prevTotalCacheWrite = 0
  let prevTotalOut = 0

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    if (!line.includes('"token_count"') && !line.includes('"turn_context"') && !line.includes('"session_meta"')) {
      continue
    }
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    const payload = obj.payload as Record<string, unknown> | undefined
    if (!payload) continue

    if (obj.type === 'turn_context' && typeof payload.model === 'string' && payload.model) {
      currentModel = payload.model
      continue
    }

    if (payload.type !== 'token_count') continue
    const info = payload.info as Record<string, unknown> | undefined
    if (!info) continue

    const tot = info.total_token_usage as Record<string, unknown> | undefined
    const last = info.last_token_usage as Record<string, unknown> | undefined

    let deltaIn = 0
    let deltaCached = 0
    let deltaCacheWrite = 0
    let deltaOut = 0

    if (tot && typeof tot === 'object') {
      const tIn = Number(tot.input_tokens) || 0
      const tCached = Number(tot.cached_input_tokens) || 0
      const tCW = Number(tot.cache_write_input_tokens) || 0
      const tOut = Number(tot.output_tokens) || 0

      // 过滤 Codex 重复推送完全相同 total_token_usage 的冗余事件
      if (tIn === prevTotalIn && tCached === prevTotalCached && tOut === prevTotalOut && tCW === prevTotalCacheWrite) {
        continue
      }

      if (tIn >= prevTotalIn && tOut >= prevTotalOut) {
        deltaIn = tIn - prevTotalIn
        deltaCached = Math.max(0, tCached - prevTotalCached)
        deltaCacheWrite = Math.max(0, tCW - prevTotalCacheWrite)
        deltaOut = tOut - prevTotalOut
      } else if (last) {
        deltaIn = Number(last.input_tokens) || 0
        deltaCached = Number(last.cached_input_tokens) || 0
        deltaCacheWrite = Number(last.cache_write_input_tokens) || 0
        deltaOut = Number(last.output_tokens) || 0
      }

      prevTotalIn = tIn
      prevTotalCached = tCached
      prevTotalCacheWrite = tCW
      prevTotalOut = tOut
    } else if (last) {
      deltaIn = Number(last.input_tokens) || 0
      deltaCached = Number(last.cached_input_tokens) || 0
      deltaCacheWrite = Number(last.cache_write_input_tokens) || 0
      deltaOut = Number(last.output_tokens) || 0
    }

    if (deltaIn + deltaOut <= 0) continue
    // Codex 的 input_tokens 包含 cached_input_tokens
    const uncached = Math.max(0, deltaIn - deltaCached)
    events.push({
      agent: 'codex',
      sessionId,
      timestampMs: parseTimestampMs(obj.timestamp, fallbackMs),
      model: currentModel,
      uncachedInput: uncached,
      cacheRead: deltaCached,
      cacheWrite: deltaCacheWrite,
      output: deltaOut,
      turns: 1,
    })
  }

  return events
}

function parseAntigravityJsonl(content: string, sessionId: string, fallbackMs: number): UsageEvent[] {
  const events: UsageEvent[] = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || !line.includes('"input_tokens"')) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const fresh = Number(obj.input_tokens) || 0
    const cacheRead = Number(obj.cache_read_tokens) || 0
    const output = Number(obj.output_tokens) || 0
    if (fresh + cacheRead + output <= 0) continue

    events.push({
      agent: 'antigravity',
      sessionId,
      timestampMs: parseTimestampMs(obj.created_at, fallbackMs),
      model: typeof obj.model === 'string' && obj.model ? obj.model : 'antigravity',
      uncachedInput: fresh,
      cacheRead,
      cacheWrite: 0,
      output,
      turns: 1,
    })
  }
  return events
}

function parseGrokUpdatesJsonl(content: string, sessionId: string, fallbackMs: number): UsageEvent[] {
  const events: UsageEvent[] = []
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

    const tsMs = parseTimestampMs(obj.timestamp, fallbackMs)
    const modelUsage = usage.modelUsage as Record<string, Record<string, unknown>> | undefined

    if (modelUsage && typeof modelUsage === 'object' && Object.keys(modelUsage).length > 0) {
      for (const [model, mu] of Object.entries(modelUsage)) {
        const totalIn = Number(mu.inputTokens) || 0
        const cRead = Number(mu.cachedReadTokens) || 0
        const cWrite = Number(mu.cacheCreationTokens) || 0
        const out = Number(mu.outputTokens) || 0
        if (totalIn + out <= 0) continue
        const costTicks = Number(mu.costUsdTicks) || 0
        events.push({
          agent: 'grok',
          sessionId,
          timestampMs: tsMs,
          model,
          uncachedInput: Math.max(0, totalIn - cRead),
          cacheRead: cRead,
          cacheWrite: cWrite,
          output: out,
          turns: Math.max(1, Number(mu.modelCalls) || 1),
          nativeCostUsd: costTicks > 0 ? costTicks / 1e10 : undefined,
        })
      }
    } else {
      const totalIn = Number(usage.inputTokens) || 0
      const cRead = Number(usage.cachedReadTokens) || 0
      const cWrite = Number(usage.cacheCreationTokens) || 0
      const out = Number(usage.outputTokens) || 0
      if (totalIn + out <= 0) continue
      const costTicks = Number(usage.costUsdTicks) || 0
      events.push({
        agent: 'grok',
        sessionId,
        timestampMs: tsMs,
        model: 'grok',
        uncachedInput: Math.max(0, totalIn - cRead),
        cacheRead: cRead,
        cacheWrite: cWrite,
        output: out,
        turns: Math.max(1, Number(usage.modelCalls ?? usage.numTurns) || 1),
        nativeCostUsd: costTicks > 0 ? costTicks / 1e10 : undefined,
      })
    }
  }
  return events
}

function parsePiOrOmpJsonl(
  content: string,
  agent: 'pi' | 'omp',
  sessionId: string,
  fallbackMs: number
): UsageEvent[] {
  const events: UsageEvent[] = []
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

    const uncached = Number(usage.input) || 0
    const cacheRead = Number(usage.cacheRead) || 0
    const cacheWrite = Number(usage.cacheWrite) || 0
    const output = (Number(usage.output) || 0) + (Number(usage.reasoning) || 0)
    if (uncached + cacheRead + cacheWrite + output <= 0) continue

    const costObj = usage.cost as Record<string, unknown> | undefined
    const nativeCost = typeof costObj?.total === 'number' && costObj.total > 0 ? costObj.total : undefined

    events.push({
      agent,
      sessionId,
      timestampMs: parseTimestampMs(obj.timestamp ?? msg.timestamp, fallbackMs),
      model: typeof msg.model === 'string' && msg.model ? msg.model : agent,
      uncachedInput: uncached,
      cacheRead,
      cacheWrite,
      output,
      turns: 1,
      nativeCostUsd: nativeCost,
    })
  }
  return events
}

// ---------- SQLite 解析器（Devin / OpenCode / Cursor） ----------

async function parseDevinSqlite(dbPath: string): Promise<UsageEvent[]> {
  if (!existsSync(dbPath)) return []
  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return []

  const events: UsageEvent[] = []
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const sessModels = new Map<string, string>()
    for (const row of db.prepare('SELECT id, model FROM sessions').all()) {
      if (typeof row.id === 'string' && typeof row.model === 'string' && row.model) {
        sessModels.set(row.id, row.model)
      }
    }

    const rows = db
      .prepare(
        `SELECT session_id, created_at, chat_message FROM message_nodes
         WHERE chat_message LIKE '%"role":"assistant"%' AND chat_message LIKE '%"input_tokens"%'`
      )
      .all()

    for (const row of rows) {
      if (typeof row.chat_message !== 'string') continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(row.chat_message) as Record<string, unknown>
      } catch {
        continue
      }
      const meta = msg.metadata as Record<string, unknown> | undefined
      const metrics = meta?.metrics as Record<string, unknown> | undefined
      if (!metrics) continue

      const uncached = Number(metrics.input_tokens) || 0
      const cacheRead = Number(metrics.cache_read_tokens) || 0
      const cacheWrite = Number(metrics.cache_creation_tokens) || 0
      const output = Number(metrics.output_tokens) || 0
      if (uncached + cacheRead + cacheWrite + output <= 0) continue

      const sid = typeof row.session_id === 'string' ? row.session_id : 'devin-session'
      const model =
        (typeof meta?.generation_model === 'string' && meta.generation_model) ||
        sessModels.get(sid) ||
        'devin'

      events.push({
        agent: 'devin',
        sessionId: sid,
        timestampMs: parseTimestampMs(meta?.created_at ?? row.created_at, Date.now()),
        model,
        uncachedInput: uncached,
        cacheRead,
        cacheWrite,
        output,
        turns: 1,
      })
    }
  } catch {
    // 忽略损坏或被锁时的临时错误
  } finally {
    db.close()
  }
  return events
}

async function parseOpenCodeSqlite(dbPath: string): Promise<{ events: UsageEvent[]; seenMsgIds: Set<string> }> {
  const events: UsageEvent[] = []
  const seenMsgIds = new Set<string>()
  if (!existsSync(dbPath)) return { events, seenMsgIds }

  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return { events, seenMsgIds }

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const rows = db
      .prepare(
        `SELECT id, session_id, time_created, data FROM message
         WHERE data LIKE '%"role":"assistant"%' AND data LIKE '%"tokens"%'`
      )
      .all()

    for (const row of rows) {
      if (typeof row.data !== 'string') continue
      let data: Record<string, unknown>
      try {
        data = JSON.parse(row.data) as Record<string, unknown>
      } catch {
        continue
      }
      if (data.role !== 'assistant') continue
      const tokens = data.tokens as Record<string, unknown> | undefined
      if (!tokens) continue

      const cache = tokens.cache as Record<string, unknown> | undefined
      const uncached = Number(tokens.input) || 0
      const cacheRead = Number(cache?.read) || 0
      const cacheWrite = Number(cache?.write) || 0
      const output = (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0)
      if (uncached + cacheRead + cacheWrite + output <= 0) continue

      if (typeof row.id === 'string') seenMsgIds.add(row.id)
      const timeObj = data.time as Record<string, unknown> | undefined
      const cost = typeof data.cost === 'number' && data.cost > 0 ? data.cost : undefined

      events.push({
        agent: 'opencode',
        sessionId: typeof row.session_id === 'string' ? row.session_id : 'opencode',
        timestampMs: parseTimestampMs(timeObj?.created ?? row.time_created, Date.now()),
        model: (typeof data.modelID === 'string' && data.modelID) || 'opencode',
        uncachedInput: uncached,
        cacheRead,
        cacheWrite,
        output,
        turns: 1,
        nativeCostUsd: cost,
      })
    }
  } catch {
    // 忽略只读异常
  } finally {
    db.close()
  }
  return { events, seenMsgIds }
}

async function parseCursorVscdb(dbPath: string): Promise<{ events: UsageEvent[]; sessionCountOnly: number }> {
  const events: UsageEvent[] = []
  let sessionCountOnly = 0
  if (!existsSync(dbPath)) return { events, sessionCountOnly }

  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return { events, sessionCountOnly }

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const cntRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM cursorDiskKV
         WHERE key LIKE 'bubbleId:%'
           AND value LIKE '%"inputTokens":%'
           AND value NOT LIKE '%"inputTokens":0%'`
      )
      .get()
    const nonZeroCount = Number(cntRow?.cnt) || 0

    if (nonZeroCount > 0) {
      const rows = db
        .prepare(
          `SELECT key, value FROM cursorDiskKV
           WHERE key LIKE 'bubbleId:%'
             AND value LIKE '%"inputTokens":%'
             AND value NOT LIKE '%"inputTokens":0%'`
        )
        .all()
      for (const row of rows) {
        if (typeof row.value !== 'string') continue
        let o: Record<string, unknown>
        try {
          o = JSON.parse(row.value) as Record<string, unknown>
        } catch {
          continue
        }
        const tc = o.tokenCount as Record<string, unknown> | undefined
        if (!tc) continue
        const inp = Number(tc.inputTokens) || 0
        const out = Number(tc.outputTokens) || 0
        if (inp + out <= 0) continue
        const parts = String(row.key || '').split(':')
        const sid = parts[1] || 'cursor'
        const modelInfo = o.modelInfo as Record<string, unknown> | undefined
        events.push({
          agent: 'cursor',
          sessionId: sid,
          timestampMs: parseTimestampMs(o.createdAt, Date.now()),
          model: (typeof modelInfo?.modelName === 'string' && modelInfo.modelName) || 'cursor',
          uncachedInput: inp,
          cacheRead: 0,
          cacheWrite: 0,
          output: out,
          turns: 1,
        })
      }
    } else {
      const compCnt = db
        .prepare(`SELECT COUNT(*) AS cnt FROM cursorDiskKV WHERE key LIKE 'composerData:%'`)
        .get()
      sessionCountOnly = Number(compCnt?.cnt) || 0
    }
  } catch {
    // 忽略只读异常
  } finally {
    db.close()
  }

  return { events, sessionCountOnly }
}

// ---------- 带文件缓存的统一采集器 ----------

export class MultiAgentUsageCollector {
  private readonly paths: Required<CollectorPaths>
  private readonly fileCache = new Map<string, { mtimeMs: number; size: number; events: UsageEvent[] }>()
  private readonly sqliteCache = new Map<
    string,
    { mtimeMs: number; size: number; events: UsageEvent[]; extra?: number; seenIds?: Set<string> }
  >()

  constructor(paths: CollectorPaths = {}) {
    const home = paths.homeDir ?? homedir()
    this.paths = {
      homeDir: home,
      claudeDir: paths.claudeDir ?? join(home, '.claude', 'projects'),
      codexDir: paths.codexDir ?? join(home, '.codex', 'sessions'),
      antigravityCliDir: paths.antigravityCliDir ?? join(home, '.gemini', 'antigravity-cli', 'brain'),
      antigravityIdeDir: paths.antigravityIdeDir ?? join(home, '.gemini', 'antigravity', 'brain'),
      grokDir: paths.grokDir ?? join(home, '.grok', 'sessions'),
      devinDbPath: paths.devinDbPath ?? join(home, '.local', 'share', 'devin', 'cli', 'sessions.db'),
      qoderCnDir: paths.qoderCnDir ?? join(home, '.qoder-cn', 'projects'),
      piDir: paths.piDir ?? join(home, '.pi', 'agent', 'sessions'),
      opencodeDir: paths.opencodeDir ?? join(home, '.local', 'share', 'opencode'),
      cursorVscdbPath:
        paths.cursorVscdbPath ??
        join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
      ompDir: paths.ompDir ?? join(home, '.omp'),
    }
  }

  private readCachedJsonl(
    fp: string,
    parser: (content: string, mtimeMs: number) => UsageEvent[]
  ): UsageEvent[] {
    let st
    try {
      st = statSync(fp)
    } catch {
      return []
    }
    const hit = this.fileCache.get(fp)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.events
    }
    try {
      const content = readFileSync(fp, 'utf-8')
      const events = parser(content, st.mtimeMs)
      this.fileCache.set(fp, { mtimeMs: st.mtimeMs, size: st.size, events })
      return events
    } catch {
      return []
    }
  }

  private async collectAllEvents(): Promise<{
    events: UsageEvent[]
    detected: Set<AgentId>
    notes: Partial<Record<AgentId, string>>
    cursorSessionsOnly: number
  }> {
    const allEvents: UsageEvent[] = []
    const detected = new Set<AgentId>()
    const notes: Partial<Record<AgentId, string>> = {}
    let cursorSessionsOnly = 0

    // 1. Claude Code
    if (existsSync(this.paths.claudeDir)) {
      detected.add('claude')
      for (const fp of walkFiles(this.paths.claudeDir, (n) => n.endsWith('.jsonl'), 4)) {
        const sid = basename(fp, '.jsonl')
        allEvents.push(
          ...this.readCachedJsonl(fp, (c, m) => parseClaudeOrQoderJsonl(c, 'claude', sid, m))
        )
      }
    }

    // 2. Codex
    if (existsSync(this.paths.codexDir)) {
      detected.add('codex')
      for (const fp of walkFiles(this.paths.codexDir, (n) => n.endsWith('.jsonl'), 5)) {
        const sid = basename(fp, '.jsonl')
        allEvents.push(...this.readCachedJsonl(fp, (c, m) => parseCodexJsonl(c, sid, m)))
      }
    }

    // 3. Antigravity (CLI/Orca + IDE)
    for (const bdir of [this.paths.antigravityCliDir, this.paths.antigravityIdeDir]) {
      if (!existsSync(bdir)) continue
      detected.add('antigravity')
      let dirs
      try {
        dirs = readdirSync(bdir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const ent of dirs) {
        if (!ent.isDirectory()) continue
        const fp = join(bdir, ent.name, '.system_generated', 'logs', 'transcript.jsonl')
        if (!existsSync(fp)) continue
        allEvents.push(...this.readCachedJsonl(fp, (c, m) => parseAntigravityJsonl(c, ent.name, m)))
      }
    }

    // 4. Grok
    if (existsSync(this.paths.grokDir)) {
      detected.add('grok')
      for (const fp of walkFiles(this.paths.grokDir, (n) => n === 'updates.jsonl', 4)) {
        const parts = fp.split('/')
        const sid = parts[parts.length - 2] || basename(fp)
        allEvents.push(...this.readCachedJsonl(fp, (c, m) => parseGrokUpdatesJsonl(c, sid, m)))
      }
    }

    // 5. Devin (SQLite)
    if (existsSync(this.paths.devinDbPath)) {
      detected.add('devin')
      try {
        const st = statSync(this.paths.devinDbPath)
        const hit = this.sqliteCache.get(this.paths.devinDbPath)
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          allEvents.push(...hit.events)
        } else {
          const evs = await parseDevinSqlite(this.paths.devinDbPath)
          this.sqliteCache.set(this.paths.devinDbPath, { mtimeMs: st.mtimeMs, size: st.size, events: evs })
          allEvents.push(...evs)
        }
      } catch {
        // ignore
      }
    }

    // 6. Qoder CN
    if (existsSync(this.paths.qoderCnDir)) {
      detected.add('qoder_cn')
      for (const fp of walkFiles(this.paths.qoderCnDir, (n) => n.endsWith('.jsonl'), 3)) {
        const sid = basename(fp, '.jsonl')
        allEvents.push(
          ...this.readCachedJsonl(fp, (c, m) => parseClaudeOrQoderJsonl(c, 'qoder_cn', sid, m))
        )
      }
    }

    // 7. Pi
    if (existsSync(this.paths.piDir)) {
      detected.add('pi')
      for (const fp of walkFiles(this.paths.piDir, (n) => n.endsWith('.jsonl'), 4)) {
        const sid = basename(fp, '.jsonl')
        allEvents.push(...this.readCachedJsonl(fp, (c, m) => parsePiOrOmpJsonl(c, 'pi', sid, m)))
      }
    }

    // 8. OpenCode (SQLite + legacy storage/message JSON)
    if (existsSync(this.paths.opencodeDir)) {
      detected.add('opencode')
      const dbPath = join(this.paths.opencodeDir, 'opencode.db')
      let seenIds = new Set<string>()
      if (existsSync(dbPath)) {
        try {
          const st = statSync(dbPath)
          const hit = this.sqliteCache.get(dbPath)
          if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            allEvents.push(...hit.events)
            seenIds = hit.seenIds ?? new Set()
          } else {
            const res = await parseOpenCodeSqlite(dbPath)
            this.sqliteCache.set(dbPath, {
              mtimeMs: st.mtimeMs,
              size: st.size,
              events: res.events,
              seenIds: res.seenMsgIds,
            })
            allEvents.push(...res.events)
            seenIds = res.seenMsgIds
          }
        } catch {
          // ignore
        }
      }
      const legacyMsgDir = join(this.paths.opencodeDir, 'storage', 'message')
      if (existsSync(legacyMsgDir)) {
        for (const fp of walkFiles(legacyMsgDir, (n) => n.endsWith('.json'), 3)) {
          const msgId = basename(fp, '.json')
          if (seenIds.has(msgId)) continue
          allEvents.push(
            ...this.readCachedJsonl(fp, (c, m) => {
              try {
                const d = JSON.parse(c) as Record<string, unknown>
                if (d.role !== 'assistant') return []
                const tokens = d.tokens as Record<string, unknown> | undefined
                if (!tokens) return []
                const cache = tokens.cache as Record<string, unknown> | undefined
                const uncached = Number(tokens.input) || 0
                const cRead = Number(cache?.read) || 0
                const cWrite = Number(cache?.write) || 0
                const out = (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0)
                if (uncached + cRead + cWrite + out <= 0) return []
                const timeObj = d.time as Record<string, unknown> | undefined
                return [
                  {
                    agent: 'opencode',
                    sessionId: typeof d.sessionID === 'string' ? d.sessionID : 'opencode',
                    timestampMs: parseTimestampMs(timeObj?.created, m),
                    model: (typeof d.modelID === 'string' && d.modelID) || 'opencode',
                    uncachedInput: uncached,
                    cacheRead: cRead,
                    cacheWrite: cWrite,
                    output: out,
                    turns: 1,
                    nativeCostUsd: typeof d.cost === 'number' && d.cost > 0 ? d.cost : undefined,
                  },
                ]
              } catch {
                return []
              }
            })
          )
        }
      }
    }

    // 9. Cursor (SQLite)
    if (existsSync(this.paths.cursorVscdbPath)) {
      detected.add('cursor')
      try {
        const st = statSync(this.paths.cursorVscdbPath)
        const hit = this.sqliteCache.get(this.paths.cursorVscdbPath)
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          allEvents.push(...hit.events)
          cursorSessionsOnly = hit.extra ?? 0
        } else {
          const res = await parseCursorVscdb(this.paths.cursorVscdbPath)
          this.sqliteCache.set(this.paths.cursorVscdbPath, {
            mtimeMs: st.mtimeMs,
            size: st.size,
            events: res.events,
            extra: res.sessionCountOnly,
          })
          allEvents.push(...res.events)
          cursorSessionsOnly = res.sessionCountOnly
        }
        if (cursorSessionsOnly > 0) {
          notes.cursor = `已检测到 ${cursorSessionsOnly} 个本地 Composer 会话，但本机 Cursor 未在本地写入非零 tokenCount`
        }
      } catch {
        // ignore
      }
    }

    // 10. OMP
    if (existsSync(this.paths.ompDir)) {
      detected.add('omp')
      for (const fp of walkFiles(this.paths.ompDir, (n) => n.endsWith('.jsonl'), 4)) {
        const sid = basename(fp, '.jsonl')
        allEvents.push(...this.readCachedJsonl(fp, (c, m) => parsePiOrOmpJsonl(c, 'omp', sid, m)))
      }
    }

    return { events: allEvents, detected, notes, cursorSessionsOnly }
  }

  /**
   * 聚合生成完整的 UsageReport
   */
  async buildReport(opts: {
    range?: TimeRange
    agents?: AgentId[]
    usdToCny?: number
    fx?: FxRateInfo
    nowMs?: number
  } = {}): Promise<UsageReport> {
    const nowMs = opts.nowMs ?? Date.now()
    const range: TimeRange = opts.range ?? '30d'
    const usdToCny =
      typeof opts.usdToCny === 'number' && opts.usdToCny > 0
        ? opts.usdToCny
        : opts.fx?.rate && opts.fx.rate > 0
          ? opts.fx.rate
          : DEFAULT_USD_TO_CNY
    const fxInfo: FxRateInfo = opts.fx ?? {
      rate: usdToCny,
      date: localDateKey(nowMs),
      source: 'fallback',
      provider: 'default',
      fetchedAtMs: 0,
    }
    const filterSet =
      opts.agents && opts.agents.length > 0 ? new Set<AgentId>(opts.agents) : null

    const { events: rawEvents, detected, notes, cursorSessionsOnly } = await this.collectAllEvents()
    const scopedByAgent = filterSet ? rawEvents.filter((e) => filterSet.has(e.agent)) : rawEvents

    // 今日边界与目标范围边界（按本机自然日）
    const todayStartMs = startOfLocalDayMs(nowMs, 0)
    let rangeStartMs = 0
    if (range === 'today') rangeStartMs = todayStartMs
    else if (range === '7d') rangeStartMs = startOfLocalDayMs(nowMs, -6)
    else if (range === '30d') rangeStartMs = startOfLocalDayMs(nowMs, -29)

    // 先统计当前时间范围内「全智能体（不受智能体勾选影响）」的固定顺序芯片数据，保证切换智能体时顶部胶囊条永不跳动/清零
    const rangeTotalsByAgent = new Map<AgentId, { tokens: number; costUsd: number }>()
    for (const meta of AGENT_METAS) {
      rangeTotalsByAgent.set(meta.id, { tokens: 0, costUsd: 0 })
    }
    for (const ev of rawEvents) {
      if (range !== 'all' && ev.timestampMs < rangeStartMs) continue
      const proc = ev.uncachedInput + ev.cacheRead + ev.cacheWrite + ev.output
      const { costUsd } = estimateUsageCost(ev)
      const acc = rangeTotalsByAgent.get(ev.agent)!
      acc.tokens += proc
      acc.costUsd += costUsd
    }
    const filterChips: AgentFilterChip[] = AGENT_METAS.map((meta) => {
      const acc = rangeTotalsByAgent.get(meta.id)!
      return {
        id: meta.id,
        name: meta.name,
        color: meta.color,
        sourceHint: meta.sourceHint,
        detected: detected.has(meta.id),
        ...(notes[meta.id] ? { tokenTrackingNote: notes[meta.id] } : {}),
        rangeTokens: acc.tokens,
        rangeCostUsd: round2(acc.costUsd),
        rangeCostCny: round2(acc.costUsd * usdToCny),
      }
    })

    // 计算今日独立汇总 & 全部活跃日期（用于 Streak）
    let todayTokens = 0
    let todayCostUsd = 0
    let todayTurns = 0
    const allActiveDates = new Set<string>()

    for (const ev of scopedByAgent) {
      if (ev.timestampMs > 0) allActiveDates.add(localDateKey(ev.timestampMs))
      if (ev.timestampMs >= todayStartMs) {
        const proc = ev.uncachedInput + ev.cacheRead + ev.cacheWrite + ev.output
        const { costUsd } = estimateUsageCost(ev)
        todayTokens += proc
        todayCostUsd += costUsd
        todayTurns += ev.turns
      }
    }

    // 计算连续活跃天数 Streak
    const sortedDates = Array.from(allActiveDates).sort()
    let longestStreak = 0
    let runningStreak = 0
    let prevDayTs: number | null = null
    for (const ds of sortedDates) {
      const [y, m, d] = ds.split('-').map(Number)
      const dayTs = new Date(y, m - 1, d).getTime()
      if (prevDayTs !== null && Math.round((dayTs - prevDayTs) / 86_400_000) === 1) {
        runningStreak += 1
      } else {
        runningStreak = 1
      }
      if (runningStreak > longestStreak) longestStreak = runningStreak
      prevDayTs = dayTs
    }

    let currentStreak = 0
    let cursorDay = new Date(nowMs)
    cursorDay.setHours(0, 0, 0, 0)
    // 如果今天还没记录，允许从昨天起算当前连续
    if (!allActiveDates.has(localDateKey(cursorDay.getTime()))) {
      cursorDay.setDate(cursorDay.getDate() - 1)
    }
    while (allActiveDates.has(localDateKey(cursorDay.getTime()))) {
      currentStreak += 1
      cursorDay.setDate(cursorDay.getDate() - 1)
    }

    // 过滤到当前选择的时间范围
    const inRange =
      range === 'all' ? scopedByAgent : scopedByAgent.filter((e) => e.timestampMs >= rangeStartMs)

    // 聚合：总计 / 按智能体 / 按模型 / 按天
    let sumUncached = 0
    let sumCacheRead = 0
    let sumCacheWrite = 0
    let sumOutput = 0
    let sumCostUsd = 0
    let sumSavingsUsd = 0
    let sumTurns = 0
    const totalSessionSet = new Set<string>()

    const agentMap = new Map<
      AgentId,
      {
        sessions: Set<string>
        turns: number
        uncached: number
        cacheRead: number
        cacheWrite: number
        output: number
        costUsd: number
        savingsUsd: number
      }
    >()

    for (const meta of AGENT_METAS) {
      agentMap.set(meta.id, {
        sessions: new Set(),
        turns: 0,
        uncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        costUsd: 0,
        savingsUsd: 0,
      })
    }

    const modelMap = new Map<
      string,
      {
        model: string
        agent: AgentId
        turns: number
        uncached: number
        cacheRead: number
        cacheWrite: number
        output: number
        costUsd: number
      }
    >()

    const dailyMap = new Map<
      string,
      {
        date: string
        totalTokens: number
        totalCostUsd: number
        uncached: number
        cacheRead: number
        cacheWrite: number
        turns: number
        byAgentTokens: Partial<Record<AgentId, number>>
        byAgentCostUsd: Partial<Record<AgentId, number>>
      }
    >()

    for (const ev of inRange) {
      const { costUsd, cacheSavingsUsd } = estimateUsageCost(ev)
      const proc = ev.uncachedInput + ev.cacheRead + ev.cacheWrite + ev.output

      sumUncached += ev.uncachedInput
      sumCacheRead += ev.cacheRead
      sumCacheWrite += ev.cacheWrite
      sumOutput += ev.output
      sumCostUsd += costUsd
      sumSavingsUsd += cacheSavingsUsd
      sumTurns += ev.turns
      totalSessionSet.add(`${ev.agent}:${ev.sessionId}`)

      const ab = agentMap.get(ev.agent)!
      ab.sessions.add(ev.sessionId)
      ab.turns += ev.turns
      ab.uncached += ev.uncachedInput
      ab.cacheRead += ev.cacheRead
      ab.cacheWrite += ev.cacheWrite
      ab.output += ev.output
      ab.costUsd += costUsd
      ab.savingsUsd += cacheSavingsUsd

      const mKey = `${ev.agent}::${ev.model}`
      let mb = modelMap.get(mKey)
      if (!mb) {
        mb = {
          model: ev.model,
          agent: ev.agent,
          turns: 0,
          uncached: 0,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
          costUsd: 0,
        }
        modelMap.set(mKey, mb)
      }
      mb.turns += ev.turns
      mb.uncached += ev.uncachedInput
      mb.cacheRead += ev.cacheRead
      mb.cacheWrite += ev.cacheWrite
      mb.output += ev.output
      mb.costUsd += costUsd

      const dk = localDateKey(ev.timestampMs || nowMs)
      let db = dailyMap.get(dk)
      if (!db) {
        db = {
          date: dk,
          totalTokens: 0,
          totalCostUsd: 0,
          uncached: 0,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 0,
          byAgentTokens: {},
          byAgentCostUsd: {},
        }
        dailyMap.set(dk, db)
      }
      db.totalTokens += proc
      db.totalCostUsd += costUsd
      db.uncached += ev.uncachedInput
      db.cacheRead += ev.cacheRead
      db.cacheWrite += ev.cacheWrite
      db.turns += ev.turns
      db.byAgentTokens[ev.agent] = (db.byAgentTokens[ev.agent] ?? 0) + proc
      db.byAgentCostUsd[ev.agent] = (db.byAgentCostUsd[ev.agent] ?? 0) + costUsd
    }

    // 补全 7d / 30d 连续日期轴（空白天填 0，折线图才平滑准确）
    if (range === '7d' || range === '30d') {
      const days = range === '7d' ? 7 : 30
      for (let i = days - 1; i >= 0; i--) {
        const dk = localDateKey(startOfLocalDayMs(nowMs, -i))
        if (!dailyMap.has(dk)) {
          dailyMap.set(dk, {
            date: dk,
            totalTokens: 0,
            totalCostUsd: 0,
            uncached: 0,
            cacheRead: 0,
            cacheWrite: 0,
            turns: 0,
            byAgentTokens: {},
            byAgentCostUsd: {},
          })
        }
      }
    } else if (range === 'today') {
      const dk = localDateKey(todayStartMs)
      if (!dailyMap.has(dk)) {
        dailyMap.set(dk, {
          date: dk,
          totalTokens: 0,
          totalCostUsd: 0,
          uncached: 0,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 0,
          byAgentTokens: {},
          byAgentCostUsd: {},
        })
      }
    }

    const totalProcessed = sumUncached + sumCacheRead + sumCacheWrite + sumOutput
    const totalInputAll = sumUncached + sumCacheRead + sumCacheWrite
    const overallCacheHit = totalInputAll > 0 ? round1((sumCacheRead / totalInputAll) * 100) : 0

    // 保持 AGENT_METAS 固定顺序，避免切换/勾选智能体时列表来回跳动
    const agents: AgentBucket[] = AGENT_METAS.map((meta) => {
      const b = agentMap.get(meta.id)!
      const proc = b.uncached + b.cacheRead + b.cacheWrite + b.output
      const inAll = b.uncached + b.cacheRead + b.cacheWrite
      const sessCnt =
        meta.id === 'cursor' && b.sessions.size === 0 && cursorSessionsOnly > 0 && range === 'all'
          ? cursorSessionsOnly
          : b.sessions.size
      return {
        id: meta.id,
        name: meta.name,
        color: meta.color,
        sourceHint: meta.sourceHint,
        detected: detected.has(meta.id),
        ...(notes[meta.id] ? { tokenTrackingNote: notes[meta.id] } : {}),
        sessions: sessCnt,
        turns: b.turns,
        processedTokens: proc,
        uncachedInput: b.uncached,
        cacheRead: b.cacheRead,
        cacheWrite: b.cacheWrite,
        output: b.output,
        cacheHitRate: inAll > 0 ? round1((b.cacheRead / inAll) * 100) : 0,
        costUsd: round2(b.costUsd),
        costCny: round2(b.costUsd * usdToCny),
        cacheSavingsUsd: round2(b.savingsUsd),
        cacheSavingsCny: round2(b.savingsUsd * usdToCny),
        sharePct: totalProcessed > 0 ? round1((proc / totalProcessed) * 100) : 0,
      }
    })

    const models: ModelBucket[] = Array.from(modelMap.values())
      .map((m) => {
        const proc = m.uncached + m.cacheRead + m.cacheWrite + m.output
        const inAll = m.uncached + m.cacheRead + m.cacheWrite
        return {
          model: m.model,
          agent: m.agent,
          agentName: AGENT_META_MAP[m.agent].name,
          turns: m.turns,
          processedTokens: proc,
          uncachedInput: m.uncached,
          cacheRead: m.cacheRead,
          output: m.output,
          cacheHitRate: inAll > 0 ? round1((m.cacheRead / inAll) * 100) : 0,
          costUsd: round2(m.costUsd),
          costCny: round2(m.costUsd * usdToCny),
        }
      })
      .sort((a, b) => b.processedTokens - a.processedTokens)
      .slice(0, 40)

    const daily: DailyPoint[] = Array.from(dailyMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => {
        const inAll = d.uncached + d.cacheRead + d.cacheWrite
        return {
          date: d.date,
          totalTokens: d.totalTokens,
          totalCostUsd: round2(d.totalCostUsd),
          totalCostCny: round2(d.totalCostUsd * usdToCny),
          cacheHitRate: inAll > 0 ? round1((d.cacheRead / inAll) * 100) : 0,
          turns: d.turns,
          byAgentTokens: d.byAgentTokens,
          byAgentCostUsd: Object.fromEntries(
            Object.entries(d.byAgentCostUsd).map(([k, v]) => [k, round2(v ?? 0)])
          ),
        }
      })

    return {
      scannedAtMs: nowMs,
      range,
      usdToCny,
      fx: fxInfo,
      selectedAgents: filterSet ? Array.from(filterSet) : [],
      filterChips,
      summary: {
        processedTokens: totalProcessed,
        uncachedInput: sumUncached,
        cacheRead: sumCacheRead,
        cacheWrite: sumCacheWrite,
        output: sumOutput,
        cacheHitRate: overallCacheHit,
        costUsd: round2(sumCostUsd),
        costCny: round2(sumCostUsd * usdToCny),
        cacheSavingsUsd: round2(sumSavingsUsd),
        cacheSavingsCny: round2(sumSavingsUsd * usdToCny),
        sessions: totalSessionSet.size,
        turns: sumTurns,
        todayTokens,
        todayCostUsd: round2(todayCostUsd),
        todayCostCny: round2(todayCostUsd * usdToCny),
        todayTurns,
        currentStreakDays: currentStreak,
        longestStreakDays: longestStreak,
      },
      agents,
      models,
      daily,
    }
  }
}

export function formatShortTokens(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
  if (v >= 10_000) return `${(v / 1_000).toFixed(0)}k`
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`
  return String(v)
}
