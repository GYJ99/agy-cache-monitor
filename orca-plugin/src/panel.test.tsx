import { assert, mockHost, mount, test } from 'orca/testing'
import type { MonitorSnapshot } from './monitor-core'
import * as panel from './panel'

const mockSnap: MonitorSnapshot = {
  scannedAtMs: Date.parse('2026-11-27T02:00:00Z'),
  global: {
    sessionCount: 1,
    active24hCount: 1,
    totalTurns: 2,
    nonFirstTurns: 1,
    totalCacheRead: 20000,
    totalFreshInput: 22000,
    totalOutput: 1200,
    overallHitRate: 47.6,
    nonFirstHitRate: 90.9,
    alertCounts: { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 },
    latestSessionId: 'aa11bb22-0000-0000-0000-000000000000',
  },
  sessions: [
    {
      id: 'aa11bb22-0000-0000-0000-000000000000',
      shortId: 'aa11bb22',
      agent: 'antigravity',
      agentLabel: 'Antigravity',
      source: 'Antigravity',
      lastUpdatedMs: Date.parse('2026-11-27T01:59:50Z'),
      turnCount: 2,
      currentModel: 'model-a',
      turn0Tokens: 20000,
      currentContextTokens: 22000,
      maxContextTokens: 22000,
      totalCacheRead: 20000,
      totalFreshInput: 22000,
      totalOutput: 1200,
      overallHitRate: 47.6,
      nonFirstHitRate: 90.9,
      avgTokensPerSec: 110,
      alertCounts: { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 },
      latestTurn: {
        turnIndex: 1,
        stepIndex: 3,
        timestampMs: Date.parse('2026-11-27T01:59:50Z'),
        gapSec: 15,
        model: 'model-a',
        cacheReadTokens: 20000,
        freshInputTokens: 2000,
        totalInputTokens: 22000,
        outputTokens: 700,
        hitRate: 90.9,
        retentionRate: 100,
        durationMs: 6000,
        tokensPerSec: 116.7,
        alert: 'none',
      },
    },
  ],
  selectedSession: {
    id: 'aa11bb22-0000-0000-0000-000000000000',
    shortId: 'aa11bb22',
    agent: 'antigravity',
    agentLabel: 'Antigravity',
    source: 'Antigravity',
    lastUpdatedMs: Date.parse('2026-11-27T01:59:50Z'),
    turnCount: 2,
    currentModel: 'model-a',
    turn0Tokens: 20000,
    currentContextTokens: 22000,
    maxContextTokens: 22000,
    totalCacheRead: 20000,
    totalFreshInput: 22000,
    totalOutput: 1200,
    overallHitRate: 47.6,
    nonFirstHitRate: 90.9,
    avgTokensPerSec: 110,
    alertCounts: { modelSwitch: 0, cacheDrop: 0, largeSpike: 0 },
    totalTurnsAvailable: 2,
    latestTurn: {
      turnIndex: 1,
      stepIndex: 3,
      timestampMs: Date.parse('2026-11-27T01:59:50Z'),
      gapSec: 15,
      model: 'model-a',
      cacheReadTokens: 20000,
      freshInputTokens: 2000,
      totalInputTokens: 22000,
      outputTokens: 700,
      hitRate: 90.9,
      retentionRate: 100,
      durationMs: 6000,
      tokensPerSec: 116.7,
      alert: 'none',
    },
    turns: [
      {
        turnIndex: 0,
        stepIndex: 1,
        timestampMs: Date.parse('2026-11-27T01:59:35Z'),
        gapSec: 0,
        model: 'model-a',
        cacheReadTokens: 0,
        freshInputTokens: 20000,
        totalInputTokens: 20000,
        outputTokens: 500,
        hitRate: 0,
        retentionRate: 100,
        durationMs: 4800,
        tokensPerSec: 104.2,
        alert: 'cold-start',
      },
      {
        turnIndex: 1,
        stepIndex: 3,
        timestampMs: Date.parse('2026-11-27T01:59:50Z'),
        gapSec: 15,
        model: 'model-a',
        cacheReadTokens: 20000,
        freshInputTokens: 2000,
        totalInputTokens: 22000,
        outputTokens: 700,
        hitRate: 90.9,
        retentionRate: 100,
        durationMs: 6000,
        tokensPerSec: 116.7,
        alert: 'none',
      },
    ],
  },
}

test('面板正确渲染多智能体缓存命中率与每轮速度', async () => {
  let refreshes = 0
  const host = mockHost({
    requests: {
      'monitor.snapshot': () => mockSnap,
      'monitor.refresh': () => {
        refreshes += 1
        return mockSnap
      },
    },
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'AI 缓存监控' }))
  assert.ok(view.find({ text: '90.9%' }))

  await view.press({ label: '立即刷新' })
  assert.equal(refreshes, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
