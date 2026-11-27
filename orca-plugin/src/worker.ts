import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildStatusBarPayload,
  TranscriptScanner,
  type AgentKind,
  type BrainDirSpec,
  type FollowContext,
  type MonitorSnapshot,
  type MultiAgentMonitorPaths,
} from './monitor-core'
import {
  loadConversationTitles,
  resolveActiveOrcaSession,
  type ActiveOrcaSessionInfo,
  type OrcaContextPaths,
} from './orca-context'

const STATUS_BAR_ID = 'agy-cache-status'
const DEFAULT_POLL_MS = 1500

export interface WorkerOptions {
  brainDirs?: BrainDirSpec[]
  paths?: MultiAgentMonitorPaths
  orcaContextPaths?: OrcaContextPaths
  perAgentLimit?: number
  pollMs?: number
  resolveActiveSession?: (workspaceId: string | null) => Promise<ActiveOrcaSessionInfo>
}

function fingerprintOf(snap: MonitorSnapshot): string {
  const s = snap.selectedSession
  const fc = snap.followContext
  return [
    snap.global.sessionCount,
    snap.global.totalTurns,
    snap.global.totalCacheRead,
    snap.global.totalFreshInput,
    snap.global.totalOutput,
    s?.id ?? '',
    s?.agent ?? '',
    s?.turnCount ?? 0,
    s?.lastUpdatedMs ?? 0,
    fc?.mode ?? '',
    fc?.activeWorkspaceId ?? '',
    fc?.activeOrcaSessionId ?? '',
    fc?.activeProvider ?? '',
    fc?.matchedConversationId ?? '',
  ].join('|')
}

export function createActivator(options: WorkerOptions = {}) {
  return function activate(orca: OrcaWorkerApi): () => void {
    const scanner = new TranscriptScanner({
      brainDirs: options.brainDirs,
      paths: options.paths,
      perAgentLimit: options.perAgentLimit,
    })
    let followMode: 'auto' | 'manual' = 'auto'
    let manualSessionId: string | null = null
    let agentFilter: AgentKind | 'all' = 'all'
    let focusedWorkspaceId: string | null = null
    let focusedWorkspaceName: string | null = null
    let lastFp = ''

    const refreshFocusedWorkspace = async (): Promise<void> => {
      if (!orca.host.has('workspace.readContext')) return
      try {
        const ctx = await orca.host.call('workspace.readContext')
        focusedWorkspaceId = ctx?.workspaceId ?? null
        focusedWorkspaceName = ctx?.displayName ?? null
      } catch {
        // ignore
      }
    }

    const resolveActive = async (): Promise<ActiveOrcaSessionInfo> => {
      if (!focusedWorkspaceId) {
        await refreshFocusedWorkspace()
      }
      if (options.resolveActiveSession) {
        return options.resolveActiveSession(focusedWorkspaceId)
      }
      return resolveActiveOrcaSession(focusedWorkspaceId, options.orcaContextPaths, {
        displayName: focusedWorkspaceName,
      })
    }

    const updateStatusBar = async (snap: MonitorSnapshot): Promise<void> => {
      if (!orca.host.has('statusBar.update')) return
      const payload = buildStatusBarPayload(snap)
      try {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ID,
          text: payload.text,
          icon: 'gauge',
          tone: payload.tone,
          tooltip: payload.tooltip,
          visible: true,
        })
      } catch {
        // ignore
      }
    }

    const lookupTitle = (titles: Map<string, string>, id: string, filePath?: string): string | undefined => {
      if (titles.has(id)) return titles.get(id)
      if (filePath && titles.has(filePath)) return titles.get(filePath)
      for (const [k, v] of titles.entries()) {
        if ((k.length >= 8 && id.includes(k)) || (id.length >= 8 && k.includes(id))) {
          return v
        }
      }
      return undefined
    }

    const buildSnapshot = async (): Promise<MonitorSnapshot> => {
      await refreshFocusedWorkspace()
      const active = await resolveActive()
      const titles = await loadConversationTitles(options.orcaContextPaths)

      const candidateIds = active.candidateIds ?? (active.nativeConversationId ? [active.nativeConversationId] : [])
      const snap = await scanner.scan({
        selectedSessionId: followMode === 'manual' ? manualSessionId : null,
        matchNativeIds: followMode === 'auto' ? candidateIds : undefined,
        activeProvider: followMode === 'auto' ? active.provider : null,
        agentFilter: followMode === 'auto' ? 'all' : agentFilter,
      })

      for (const s of snap.sessions) {
        if (!s.title) {
          const t = lookupTitle(titles, s.id, s.filePath)
          if (t) s.title = t
        }
      }
      if (snap.selectedSession && !snap.selectedSession.title) {
        const t = lookupTitle(titles, snap.selectedSession.id, snap.selectedSession.filePath)
        if (t) snap.selectedSession.title = t
      }

      const matchedId =
        followMode === 'auto' &&
        snap.selectedSession &&
        candidateIds.some(
          (cid) =>
            cid &&
            (snap.selectedSession!.id === cid ||
              snap.selectedSession!.filePath === cid ||
              (cid.length >= 8 && snap.selectedSession!.id.includes(cid)) ||
              (snap.selectedSession!.id.length >= 8 && cid.includes(snap.selectedSession!.id)))
        )
          ? snap.selectedSession.id
          : null

      const followContext: FollowContext = {
        mode: followMode,
        activeWorkspaceId: active.workspaceId ?? focusedWorkspaceId,
        activeWorkspaceName: focusedWorkspaceName,
        activeOrcaSessionId: active.orcaSessionId,
        activeProvider: active.provider,
        matchedConversationId: matchedId,
        activeTitle: active.title ?? (snap.selectedSession?.title ?? null),
      }

      snap.followContext = followContext
      return JSON.parse(JSON.stringify(snap)) as MonitorSnapshot
    }

    const scanAndBroadcast = async (forcePost: boolean): Promise<MonitorSnapshot> => {
      const snap = await buildSnapshot()
      const fp = fingerprintOf(snap)
      const changed = fp !== lastFp
      lastFp = fp

      if (changed || forcePost) {
        await updateStatusBar(snap)
        orca.panels.post('monitor.updated', snap)
      }
      return snap
    }

    orca.events.on('workspace.changed', (payload) => {
      focusedWorkspaceId = payload?.context?.workspaceId ?? null
      focusedWorkspaceName = payload?.context?.displayName ?? null
      void scanAndBroadcast(true)
    })

    const applyInput = (input?: {
      sessionId?: string | null
      followMode?: 'auto' | 'manual'
      agentFilter?: AgentKind | 'all'
    }) => {
      if (!input) return
      if (input.agentFilter) agentFilter = input.agentFilter
      if (input.followMode) followMode = input.followMode
      if ('sessionId' in input) {
        if (input.sessionId) {
          manualSessionId = input.sessionId
          if (!input.followMode) followMode = 'manual'
        } else {
          manualSessionId = null
          if (!input.followMode) followMode = 'auto'
        }
      }
    }

    orca.panels.handle('monitor.snapshot', async (input) => {
      applyInput(input)
      const snap = await buildSnapshot()
      lastFp = fingerprintOf(snap)
      await updateStatusBar(snap)
      return snap
    })

    orca.panels.handle('monitor.refresh', async (input) => {
      applyInput(input)
      return scanAndBroadcast(true)
    })

    orca.commands.register('agy-cache-monitor.refresh', async () => {
      const snap = await scanAndBroadcast(true)
      return buildStatusBarPayload(snap).text
    })

    void scanAndBroadcast(true)
    const pollMs = options.pollMs ?? DEFAULT_POLL_MS
    const timer =
      pollMs > 0
        ? setInterval(() => {
            void scanAndBroadcast(false)
          }, pollMs)
        : null

    return () => {
      if (timer) clearInterval(timer)
    }
  }
}

export default createActivator()
