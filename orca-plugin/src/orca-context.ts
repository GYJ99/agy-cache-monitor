/**
 * 只读解析 Orca 当前聚焦的会话标签页与多智能体原生会话 ID 的精确 1:1 映射。
 * 兼容 Antigravity、Codex、Claude Code、Grok、Devin、Qoder CN、Pi、OpenCode、OMP。
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ActiveOrcaSessionInfo {
  workspaceId: string | null
  orcaSessionId: string | null
  provider: string | null
  nativeConversationId: string | null
  /** 候选原生 ID / 文件路径列表（供多智能体日志匹配） */
  candidateIds: string[]
  title: string | null
}

export interface OrcaContextPaths {
  profileStateDbPath?: string
  agentSessionDbPath?: string
  agySummariesDbPath?: string
}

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

function defaultPaths(): Required<OrcaContextPaths> {
  const home = homedir()
  const orcaBase = join(home, 'Library', 'Application Support', 'Orca')
  return {
    profileStateDbPath: join(orcaBase, 'profiles', 'local-default', 'profile-state.db'),
    agentSessionDbPath: join(orcaBase, 'agent-session-domain.db'),
    agySummariesDbPath: join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
  }
}

function stripSessionTabPrefix(tabId: string): string {
  return tabId.replace(/^structured-agent-session-/, '').trim()
}

function readPartJson(db: InstanceType<DatabaseSyncCtor>, keyTuple: [string, string]): unknown {
  const row = db
    .prepare(
      `SELECT payload FROM profile_state_document_parts
       WHERE domain = 'workspaceSession' AND part_key = ?`
    )
    .get(JSON.stringify(keyTuple))
  if (!row || typeof row.payload !== 'string') return null
  try {
    return JSON.parse(row.payload)
  } catch {
    return null
  }
}

interface UnifiedTab {
  id?: string
  entityId?: string
  contentType?: string
  agentSessionAgent?: string | null
  label?: string | null
  customLabel?: string | null
  lastFocusedAt?: number
}

interface TabGroup {
  id?: string
  activeTabId?: string | null
}

function findMostRecentWorkspaceId(db: InstanceType<DatabaseSyncCtor>): string | null {
  const rows = db
    .prepare(
      `SELECT part_key, payload FROM profile_state_document_parts
       WHERE domain = 'workspaceSession' AND part_key LIKE '["lastVisitedAtByWorktreeId",%'`
    )
    .all()
  let bestWs: string | null = null
  let bestTs = 0
  for (const r of rows) {
    if (typeof r.part_key !== 'string' || typeof r.payload !== 'string') continue
    const ts = Number(r.payload) || 0
    if (ts <= bestTs) continue
    try {
      const tuple = JSON.parse(r.part_key) as unknown[]
      if (typeof tuple[1] === 'string') {
        const raw = tuple[1]
        bestWs = raw.includes('|') ? raw.slice(raw.indexOf('|') + 1) : raw
        bestTs = ts
      }
    } catch {
      // ignore
    }
  }
  return bestWs
}

function extractHandleChainIds(recordJsonStr: string): string[] {
  const out: string[] = []
  try {
    const rec = JSON.parse(recordJsonStr) as Record<string, unknown>
    const chain = rec.providerHandleChain
    if (Array.isArray(chain)) {
      for (let i = chain.length - 1; i >= 0; i--) {
        const item = chain[i] as Record<string, unknown> | null
        if (!item || typeof item !== 'object') continue
        for (const k of ['nativeId', 'sessionId', 'threadId', 'conversationId', 'path', 'id']) {
          const v = item[k]
          if (typeof v === 'string' && v.trim() && !out.includes(v.trim())) {
            out.push(v.trim())
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return out
}

export async function resolveActiveOrcaSession(
  workspaceId: string | null,
  customPaths: OrcaContextPaths = {}
): Promise<ActiveOrcaSessionInfo> {
  const result: ActiveOrcaSessionInfo = {
    workspaceId,
    orcaSessionId: null,
    provider: null,
    nativeConversationId: null,
    candidateIds: [],
    title: null,
  }

  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return result

  const paths = { ...defaultPaths(), ...customPaths }

  if (existsSync(paths.profileStateDbPath)) {
    let db
    try {
      db = new DatabaseSync(paths.profileStateDbPath, { readOnly: true })
      const effectiveWsId = workspaceId || findMostRecentWorkspaceId(db)
      result.workspaceId = effectiveWsId
      if (!effectiveWsId) return result

      let activeTabId: string | null = null
      const activeGroupId = readPartJson(db, ['activeGroupIdByWorktree', effectiveWsId])
      const tabGroups = readPartJson(db, ['tabGroups', effectiveWsId])
      if (Array.isArray(tabGroups) && tabGroups.length > 0) {
        const groups = tabGroups as TabGroup[]
        const matchedGroup =
          (typeof activeGroupId === 'string'
            ? groups.find((g) => g.id === activeGroupId)
            : null) ?? groups[0]
        if (typeof matchedGroup?.activeTabId === 'string' && matchedGroup.activeTabId.trim()) {
          activeTabId = matchedGroup.activeTabId.trim()
        }
      }

      if (!activeTabId) {
        const legacyActive = readPartJson(db, ['activeTabIdByWorktree', effectiveWsId])
        if (typeof legacyActive === 'string' && legacyActive.trim()) {
          activeTabId = legacyActive.trim()
        }
      }

      const unifiedTabsRaw = readPartJson(db, ['unifiedTabs', effectiveWsId])
      const unifiedTabs = Array.isArray(unifiedTabsRaw) ? (unifiedTabsRaw as UnifiedTab[]) : []

      let matchedTab: UnifiedTab | undefined
      if (activeTabId) {
        matchedTab = unifiedTabs.find((t) => t.id === activeTabId)
      }
      if (!matchedTab && unifiedTabs.length > 0) {
        matchedTab = [...unifiedTabs]
          .filter((t) => t.contentType === 'agent-session')
          .sort((a, b) => (b.lastFocusedAt ?? 0) - (a.lastFocusedAt ?? 0))[0]
      }

      if (matchedTab) {
        if (typeof matchedTab.entityId === 'string' && matchedTab.entityId.trim()) {
          result.orcaSessionId = matchedTab.entityId.trim()
        } else if (typeof matchedTab.id === 'string' && matchedTab.id.trim()) {
          result.orcaSessionId = stripSessionTabPrefix(matchedTab.id)
        }
        if (typeof matchedTab.agentSessionAgent === 'string' && matchedTab.agentSessionAgent) {
          result.provider = matchedTab.agentSessionAgent
        }
        const lbl = matchedTab.customLabel || matchedTab.label
        if (typeof lbl === 'string' && lbl.trim()) {
          result.title = lbl.trim()
        }
      } else if (activeTabId) {
        result.orcaSessionId = stripSessionTabPrefix(activeTabId)
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  if (!result.orcaSessionId) return result

  if (existsSync(paths.agentSessionDbPath)) {
    let db
    try {
      db = new DatabaseSync(paths.agentSessionDbPath, { readOnly: true })
      const row = db
        .prepare(
          `SELECT adopted_native_id, record_json,
                  json_extract(record_json, '$.provider') AS provider,
                  json_extract(record_json, '$.conversationName') AS conv_name
           FROM agent_session_records
           WHERE session_id = ?`
        )
        .get(result.orcaSessionId)

      if (row) {
        if (!result.provider && typeof row.provider === 'string' && row.provider) {
          result.provider = row.provider
        }
        if (typeof row.adopted_native_id === 'string' && row.adopted_native_id) {
          result.nativeConversationId = row.adopted_native_id
          result.candidateIds.push(row.adopted_native_id)
        }
        if (typeof row.record_json === 'string') {
          for (const cid of extractHandleChainIds(row.record_json)) {
            if (!result.candidateIds.includes(cid)) result.candidateIds.push(cid)
          }
          if (!result.nativeConversationId && result.candidateIds.length > 0) {
            result.nativeConversationId = result.candidateIds[0]
          }
        }
        if (!result.title && typeof row.conv_name === 'string' && row.conv_name.trim()) {
          result.title = row.conv_name.trim()
        }
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  // 把 Orca sessionId 也作为最后候选（部分 provider 直接复用同一 UUID）
  if (!result.candidateIds.includes(result.orcaSessionId)) {
    result.candidateIds.push(result.orcaSessionId)
  }

  return result
}

export async function loadConversationTitles(
  customPaths: OrcaContextPaths = {}
): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  const DatabaseSync = await getDatabaseSync()
  if (!DatabaseSync) return titles

  const paths = { ...defaultPaths(), ...customPaths }
  const orcaSessionToLabel = new Map<string, string>()

  if (existsSync(paths.profileStateDbPath)) {
    let db
    try {
      db = new DatabaseSync(paths.profileStateDbPath, { readOnly: true })
      const rows = db
        .prepare(
          `SELECT payload FROM profile_state_document_parts
           WHERE domain = 'workspaceSession' AND part_key LIKE '["unifiedTabs",%'`
        )
        .all()
      for (const r of rows) {
        if (typeof r.payload !== 'string') continue
        try {
          const tabs = JSON.parse(r.payload) as UnifiedTab[]
          if (!Array.isArray(tabs)) continue
          for (const t of tabs) {
            const sid = t.entityId || (t.id ? stripSessionTabPrefix(t.id) : '')
            const lbl = t.customLabel || t.label
            if (sid && typeof lbl === 'string' && lbl.trim()) {
              orcaSessionToLabel.set(sid, lbl.trim())
            }
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  if (existsSync(paths.agentSessionDbPath)) {
    let db
    try {
      db = new DatabaseSync(paths.agentSessionDbPath, { readOnly: true })
      const rows = db
        .prepare(
          `SELECT session_id, adopted_native_id, record_json, json_extract(record_json, '$.conversationName') AS conv_name
           FROM agent_session_records`
        )
        .all()
      for (const r of rows) {
        const sid = typeof r.session_id === 'string' ? r.session_id : ''
        const label =
          orcaSessionToLabel.get(sid) ||
          (typeof r.conv_name === 'string' ? r.conv_name.trim() : '')
        if (!label) continue
        if (typeof r.adopted_native_id === 'string' && r.adopted_native_id && !titles.has(r.adopted_native_id)) {
          titles.set(r.adopted_native_id, label)
        }
        if (typeof r.record_json === 'string') {
          for (const cid of extractHandleChainIds(r.record_json)) {
            if (!titles.has(cid)) titles.set(cid, label)
          }
        }
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  if (existsSync(paths.agySummariesDbPath)) {
    let db
    try {
      db = new DatabaseSync(paths.agySummariesDbPath, { readOnly: true })
      const rows = db
        .prepare(`SELECT conversation_id, title FROM conversation_summaries WHERE title IS NOT NULL AND title != ''`)
        .all()
      for (const r of rows) {
        if (
          typeof r.conversation_id === 'string' &&
          typeof r.title === 'string' &&
          r.title.trim() &&
          !titles.has(r.conversation_id)
        ) {
          titles.set(r.conversation_id, r.title.trim())
        }
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  return titles
}
