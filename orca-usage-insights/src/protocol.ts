import type { AgentId, TimeRange, UsageReport } from './collector'

export {}

export interface UsageQueryInput {
  range?: TimeRange
  agents?: AgentId[]
  /** 传入具体正数表示手动覆盖汇率；传 null 表示恢复为每日自动实时汇率 */
  usdToCny?: number | null
}

declare module 'orca' {
  interface PluginRequests {
    /** 读取聚合后的多智能体用量报告 */
    'usage.report': { input?: UsageQueryInput; output: UsageReport }
    /** 强制刷新采集并更新底部状态栏 */
    'usage.refresh': { input?: UsageQueryInput; output: UsageReport }
  }
  interface PluginPanelEvents {
    /** 当周期扫描检测到用量变化或手动刷新时，向打开的面板推送新报告 */
    'usage.updated': UsageReport
  }
}
