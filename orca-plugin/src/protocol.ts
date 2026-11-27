import type { AgentKind, MonitorSnapshot } from './monitor-core'

export {}

export interface SnapshotRequestInput {
  sessionId?: string | null
  followMode?: 'auto' | 'manual'
  agentFilter?: AgentKind | 'all'
}

declare module 'orca' {
  interface PluginRequests {
    'monitor.snapshot': { input?: SnapshotRequestInput; output: MonitorSnapshot }
    'monitor.refresh': { input?: SnapshotRequestInput; output: MonitorSnapshot }
  }
  interface PluginPanelEvents {
    'monitor.updated': MonitorSnapshot
  }
}
