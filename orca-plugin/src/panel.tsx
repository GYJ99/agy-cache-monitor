import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  KeyValue,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  type PanelContext,
  type TableColumn,
  type TableRow,
  type Tone,
} from 'orca'
import type { AgentKind, MonitorSnapshot, TurnAlert, TurnMetric } from './monitor-core'

const snapshotAtom = atom<MonitorSnapshot | null>(null)
const followAutoAtom = atom<boolean>('followAuto', true)
const agentFilterAtom = atom<AgentKind | 'all'>('agentFilter', 'all')
const activeTabAtom = atom<string>('activeTab', 'turns')
const loadingAtom = atom<boolean>(false)
const errorAtom = atom<string | null>(null)

function fmtTokens(n: number): string {
  const value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(0)}k`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

function fmtGap(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s'
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`
  return `${(sec / 3600).toFixed(1)}h`
}

function fmtSpeed(tps: number | null | undefined): string {
  if (typeof tps !== 'number' || !Number.isFinite(tps) || tps <= 0) return '-'
  if (tps >= 100) return `${Math.round(tps)} t/s`
  return `${tps.toFixed(1)} t/s`
}

function toneForHitRate(rate: number, turnCount: number): Tone {
  if (turnCount <= 1) return 'accent'
  if (rate >= 85) return 'success'
  if (rate >= 65) return 'warning'
  return 'danger'
}

function alertLabel(alert: TurnAlert): string {
  switch (alert) {
    case 'cold-start':
      return '冷启动'
    case 'model-switch':
      return '切模型掉缓存'
    case 'cache-drop':
      return '缓存骤降'
    case 'large-spike':
      return '单轮大输入'
    default:
      return '正常'
  }
}

function truncateTitle(title: string | undefined, maxLen = 18): string {
  if (!title) return ''
  return title.length > maxLen ? `${title.slice(0, maxLen)}…` : title
}

async function fetchSnapshot(
  refresh: boolean,
  opts?: {
    sessionId?: string | null
    followMode?: 'auto' | 'manual'
    agentFilter?: AgentKind | 'all'
  }
): Promise<void> {
  set(loadingAtom, true)
  set(errorAtom, null)
  try {
    const mode = opts?.followMode ?? (read(followAutoAtom) ? 'auto' : 'manual')
    const filter = opts?.agentFilter ?? read(agentFilterAtom)
    const payload =
      opts && 'sessionId' in opts
        ? { sessionId: opts.sessionId, followMode: mode, agentFilter: filter }
        : { followMode: mode, agentFilter: filter }
    const snap = refresh
      ? await plugin.request('monitor.refresh', payload)
      : await plugin.request('monitor.snapshot', payload)
    set(snapshotAtom, snap)
    if (snap.followContext) {
      set(followAutoAtom, snap.followContext.mode === 'auto')
    }
  } catch (err) {
    set(errorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(loadingAtom, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('monitor.updated', (snap) => {
      set(snapshotAtom, snap)
      if (snap.followContext) {
        set(followAutoAtom, snap.followContext.mode === 'auto')
      }
    })
  )
  void fetchSnapshot(false, { followMode: 'auto' })
}

const TURN_COLUMNS: readonly TableColumn[] = [
  { key: 'turn', label: '轮次', width: 'xs' },
  { key: 'gap', label: '间隔', width: 'xs', hideBelow: 'sm' },
  { key: 'cache', label: '缓存命中', align: 'end', width: 'sm' },
  { key: 'fresh', label: '新增输入', align: 'end', width: 'sm' },
  { key: 'output', label: '输出', align: 'end', width: 'xs', hideBelow: 'sm' },
  { key: 'speed', label: '速度', align: 'end', width: 'sm' },
  { key: 'hit', label: '命中率', align: 'end', width: 'sm' },
  { key: 'status', label: '状态', width: 'sm', hideBelow: 'md' },
]

const AGENT_FILTER_OPTIONS: readonly { value: AgentKind | 'all'; label: string }[] = [
  { value: 'all', label: '全部智能体' },
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'grok', label: 'Grok' },
  { value: 'devin', label: 'Devin' },
  { value: 'qoder_cn', label: 'Qoder CN' },
  { value: 'pi', label: 'Pi' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'omp', label: 'OMP' },
]

function buildTurnRows(turns: readonly TurnMetric[]): TableRow[] {
  return [...turns].reverse().map((t) => ({
    key: `t-${t.turnIndex}-${t.stepIndex}`,
    cells: {
      turn: `T${String(t.turnIndex).padStart(2, '0')}`,
      gap: t.turnIndex === 0 ? '-' : fmtGap(t.gapSec),
      cache: fmtTokens(t.cacheReadTokens),
      fresh: `+${fmtTokens(t.freshInputTokens)}`,
      output: fmtTokens(t.outputTokens),
      speed: fmtSpeed(t.tokensPerSec),
      hit: `${t.hitRate.toFixed(1)}%`,
      status: alertLabel(t.alert),
    },
  }))
}

export default function Panel() {
  const snap = read(snapshotAtom)
  const followAuto = read(followAutoAtom)
  const agentFilter = read(agentFilterAtom)
  const loading = read(loadingAtom)
  const err = read(errorAtom)
  const tab = read(activeTabAtom)

  if (!snap && loading) {
    return (
      <Stack gap="md" align="center">
        <Spinner label="正在扫描多智能体会话日志..." />
        <Text muted size="sm">
          正在读取本地会话记录...
        </Text>
      </Stack>
    )
  }

  if (err && !snap) {
    return (
      <Stack gap="md">
        <Callout tone="danger" title="读取监控数据失败">
          {err}
        </Callout>
        <Button onPress={() => void fetchSnapshot(true)} icon="refresh">
          重试
        </Button>
      </Stack>
    )
  }

  if (!snap || !snap.selectedSession) {
    return (
      <EmptyState
        icon="gauge"
        title="暂无匹配的会话记录"
        description="未在所选范围内找到带 Token 记录的本地会话日志。"
      >
        <Button
          onPress={() => {
            set(agentFilterAtom, 'all')
            void fetchSnapshot(true, { agentFilter: 'all', followMode: 'auto', sessionId: null })
          }}
          icon="refresh"
        >
          查看全部智能体
        </Button>
      </EmptyState>
    )
  }

  const cur = snap.selectedSession
  const lt = cur.latestTurn
  const fc = snap.followContext
  const hitTone = toneForHitRate(cur.nonFirstHitRate, cur.turnCount)
  const latestHitTone = toneForHitRate(lt.hitRate, cur.turnCount)
  const ctxTone: Tone =
    cur.currentContextTokens >= 250_000
      ? 'danger'
      : cur.currentContextTokens >= 180_000
        ? 'warning'
        : 'neutral'

  const isMatchedLive = Boolean(fc?.mode === 'auto' && fc.matchedConversationId === cur.id)
  const isUnmatchedActive = Boolean(
    fc?.mode === 'auto' && fc.activeProvider && !fc.matchedConversationId
  )

  const sessionOptions = snap.sessions.map((s) => {
    const prefix = fc?.matchedConversationId === s.id ? '● ' : ''
    const titlePart = s.title ? `${truncateTitle(s.title, 16)} · ` : ''
    return {
      value: s.id,
      label: `${prefix}[${s.agentLabel}] ${titlePart}${s.shortId} · ${s.turnCount}轮 (${s.nonFirstHitRate.toFixed(0)}%)`,
    }
  })

  const hasAlerts =
    cur.alertCounts.modelSwitch > 0 || cur.alertCounts.cacheDrop > 0 || cur.alertCounts.largeSpike > 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>AI 缓存监控</Heading>
          <Badge tone="accent">{cur.agentLabel}</Badge>
          <Badge tone={hitTone}>
            {cur.turnCount > 1 ? `${cur.nonFirstHitRate.toFixed(1)}%` : '冷启动'}
          </Badge>
        </Row>
        <IconButton
          icon="refresh"
          label="立即刷新"
          variant="ghost"
          size="sm"
          disabled={loading}
          onPress={() => void fetchSnapshot(true)}
        />
      </Row>

      <Row justify="between" align="center" gap="sm">
        <Switch
          label="跟随当前窗口"
          checked={followAuto}
          onChange={(checked) => {
            if (checked === followAuto) return
            set(followAutoAtom, checked)
            void fetchSnapshot(true, {
              followMode: checked ? 'auto' : 'manual',
              sessionId: checked ? null : cur.id,
            })
          }}
        />
        <Badge tone={isMatchedLive ? 'success' : isUnmatchedActive ? 'warning' : 'neutral'}>
          {isMatchedLive
            ? `已同步 · ${cur.agentLabel}`
            : isUnmatchedActive
              ? `当前窗口: ${fc?.activeProvider}`
              : followAuto
                ? '等待活跃会话'
                : '手动锁定'}
        </Badge>
      </Row>

      {isUnmatchedActive && (
        <Callout
          tone="neutral"
          title={`当前窗口 (${fc?.activeProvider}${fc?.activeTitle ? ` · ${truncateTitle(fc.activeTitle, 18)}` : ''}) 暂无本地 Token 日志`}
        >
          已自动回退显示最近活跃的 {cur.agentLabel} 会话；当前会话产出 Token 后将自动同步。
        </Callout>
      )}

      {!followAuto && (
        <Select
          label="按智能体筛选"
          labelHidden
          value={agentFilter}
          options={AGENT_FILTER_OPTIONS}
          onChange={(v) => {
            const next = v as AgentKind | 'all'
            if (next === agentFilter) return
            set(agentFilterAtom, next)
            void fetchSnapshot(false, { agentFilter: next, followMode: 'manual', sessionId: null })
          }}
        />
      )}

      <Select
        label="选择会话"
        labelHidden
        value={cur.id}
        options={sessionOptions}
        onChange={(nextId) => {
          if (!nextId || nextId === cur.id) return
          set(followAutoAtom, false)
          void fetchSnapshot(false, { sessionId: nextId, followMode: 'manual' })
        }}
      />

      <Grid columns={2} gap="sm">
        <Box border background="card" radius="md" padding="sm" gap="xs">
          <Text muted size="xs">
            最新一轮命中率
          </Text>
          <Row justify="between" align="center">
            <Text size="md" weight="semibold" tone={latestHitTone}>
              {cur.turnCount > 1 ? `${lt.hitRate.toFixed(1)}%` : '0.0%'}
            </Text>
            <Badge tone={latestHitTone}>{alertLabel(lt.alert)}</Badge>
          </Row>
          <Progress label="最新一轮缓存命中率" labelHidden value={Math.round(lt.hitRate)} />
        </Box>

        <Box border background="card" radius="md" padding="sm" gap="xs">
          <Text muted size="xs">
            当前上下文 / 峰值
          </Text>
          <Text size="md" weight="semibold" tone={ctxTone}>
            {fmtTokens(cur.currentContextTokens)} / {fmtTokens(cur.maxContextTokens)}
          </Text>
          <Text muted size="xs">
            首轮 {fmtTokens(cur.turn0Tokens)} · 共 {cur.turnCount} 轮
          </Text>
        </Box>

        <Box border background="card" radius="md" padding="sm" gap="xs">
          <Text muted size="xs">
            本轮速度 / 会话均值
          </Text>
          <Text size="md" weight="semibold" tone="accent">
            {fmtSpeed(lt.tokensPerSec)} / {fmtSpeed(cur.avgTokensPerSec)}
          </Text>
          <Text muted size="xs">
            新增 +{fmtTokens(lt.freshInputTokens)} · 输出 {fmtTokens(lt.outputTokens)}
          </Text>
        </Box>

        <Box border background="card" radius="md" padding="sm" gap="xs">
          <Text muted size="xs">
            近期全智能体命中率
          </Text>
          <Text size="md" weight="semibold" tone={toneForHitRate(snap.global.nonFirstHitRate, 2)}>
            {snap.global.nonFirstHitRate.toFixed(1)}%
          </Text>
          <Text muted size="xs">
            {snap.global.sessionCount} 会话 · {snap.global.totalTurns} 轮
          </Text>
        </Box>
      </Grid>

      {hasAlerts && (
        <Callout
          tone={cur.alertCounts.modelSwitch > 0 || cur.alertCounts.cacheDrop > 0 ? 'warning' : 'neutral'}
          title="本会话缓存损耗提示"
        >
          {`切模型掉缓存 ${cur.alertCounts.modelSwitch} 次 · 缓存骤降 ${cur.alertCounts.cacheDrop} 次 · 单轮大输入(>8k) ${cur.alertCounts.largeSpike} 次。`}
        </Callout>
      )}

      <Tabs label="详情视图" value={tab} onChange={(v) => set(activeTabAtom, v)}>
        <Tab value="turns" label={`逐轮明细 (${cur.turns.length})`} icon="activity">
          <Table
            label="逐轮输入输出、速度与缓存明细"
            columns={TURN_COLUMNS}
            rows={buildTurnRows(cur.turns)}
            maxHeight="lg"
            emptyText="暂无轮次记录"
          />
        </Tab>

        <Tab value="global" label="会话与汇总" icon="bar-chart-3">
          <Stack gap="sm">
            <Card title="当前会话汇总">
              <KeyValue
                items={[
                  { label: '智能体 / 模型', value: `${cur.agentLabel} · ${cur.currentModel}` },
                  { label: '会话标题', value: cur.title || '(未命名)' },
                  { label: '会话 ID', value: cur.id, code: true },
                  { label: '平均输出速度', value: fmtSpeed(cur.avgTokensPerSec), tone: 'accent' },
                  { label: '累计缓存命中', value: fmtTokens(cur.totalCacheRead), tone: 'success' },
                  { label: '累计新增 / 输出', value: `+${fmtTokens(cur.totalFreshInput)} / ${fmtTokens(cur.totalOutput)}` },
                  {
                    label: '全轮 / 非首轮命中率',
                    value: `${cur.overallHitRate.toFixed(1)}% / ${cur.nonFirstHitRate.toFixed(1)}%`,
                    tone: hitTone,
                  },
                ]}
              />
            </Card>

            <Card title="近期多智能体汇总">
              <KeyValue
                items={[
                  { label: '覆盖会话 / 24h 活跃', value: `${snap.global.sessionCount} / ${snap.global.active24hCount}` },
                  { label: '总调用轮次', value: snap.global.totalTurns },
                  { label: '总缓存命中', value: fmtTokens(snap.global.totalCacheRead), tone: 'success' },
                  { label: '总新增 / 总输出', value: `+${fmtTokens(snap.global.totalFreshInput)} / ${fmtTokens(snap.global.totalOutput)}` },
                  {
                    label: '异常计数',
                    value: `切模型 ${snap.global.alertCounts.modelSwitch} · 骤降 ${snap.global.alertCounts.cacheDrop} · 大输入 ${snap.global.alertCounts.largeSpike}`,
                  },
                ]}
              />
            </Card>
          </Stack>
        </Tab>
      </Tabs>

      <Row justify="between" align="center">
        <Text muted size="xs">
          兼容 9 大智能体 · 纯本地只读
        </Text>
        <Text muted size="xs">
          更新于 <RelativeTime at={snap.scannedAtMs} format="short" muted />
        </Text>
      </Row>
    </Stack>
  )
}
