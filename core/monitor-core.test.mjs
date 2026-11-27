import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildStatusBarPayload,
  formatGap,
  formatTokens,
  parseTranscriptContent,
  TranscriptScanner,
} from './monitor-core.mjs'

test('parseTranscriptContent 计算命中率、间隔与异常标注', () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      content: 'secret prompt should never leak',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-26T08:00:00Z',
      model: 'model-a',
      input_tokens: 20000,
      cache_read_tokens: 0,
      output_tokens: 500,
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-26T08:00:30Z',
      model: 'model-a',
      input_tokens: 2000,
      cache_read_tokens: 20000,
      output_tokens: 600,
    }),
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-26T08:01:00Z',
      model: 'model-a',
      input_tokens: 9500,
      cache_read_tokens: 22000,
      output_tokens: 700,
    }),
    JSON.stringify({
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-26T08:02:00Z',
      model: 'model-b',
      input_tokens: 31500,
      cache_read_tokens: 0,
      output_tokens: 400,
    }),
  ].join('\n')

  const session = parseTranscriptContent(lines, {
    id: '12345678-aaaa-bbbb-cccc-1234567890ab',
    source: 'CLI/Orca',
  })

  assert.ok(session)
  assert.equal(session.shortId, '12345678')
  assert.equal(session.turnCount, 4)
  assert.equal(session.turn0Tokens, 20000)
  assert.equal(session.turns[0].alert, 'cold-start')
  assert.equal(session.turns[1].alert, 'none')
  assert.equal(session.turns[1].gapSec, 30)
  assert.equal(session.turns[1].hitRate, 90.9)
  assert.equal(session.turns[2].alert, 'large-spike')
  assert.equal(session.turns[3].alert, 'model-switch')
  assert.equal(session.alertCounts.largeSpike, 1)
  assert.equal(session.alertCounts.modelSwitch, 1)
  assert.equal(session.alertCounts.cacheDrop, 0)
  // 隐私保护：不包含任何正文内容
  assert.equal(JSON.stringify(session).includes('secret prompt'), false)
})

test('TranscriptScanner 增量缓存与状态栏输出', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-monitor-test-'))
  try {
    const convDir = join(root, 'abcdef01-2222-3333-4444-555555555555', '.system_generated', 'logs')
    mkdirSync(convDir, { recursive: true })
    const fp = join(convDir, 'transcript.jsonl')
    writeFileSync(
      fp,
      [
        JSON.stringify({
          step_index: 1,
          created_at: '2026-11-26T09:00:00Z',
          model: 'model-a',
          input_tokens: 15000,
          cache_read_tokens: 0,
          output_tokens: 300,
        }),
        JSON.stringify({
          step_index: 2,
          created_at: '2026-11-26T09:00:20Z',
          model: 'model-a',
          input_tokens: 1000,
          cache_read_tokens: 15000,
          output_tokens: 400,
        }),
      ].join('\n'),
      'utf-8'
    )

    const scanner = new TranscriptScanner({
      brainDirs: [{ dir: root, source: 'CLI/Orca' }],
    })
    const snap1 = scanner.scan({ nowMs: Date.parse('2026-11-26T09:05:00Z') })
    assert.equal(snap1.global.sessionCount, 1)
    assert.equal(snap1.global.nonFirstHitRate, 93.8)
    assert.equal(snap1.selectedSession?.turns.length, 2)

    const sb = buildStatusBarPayload(snap1)
    assert.equal(sb.tone, 'success')
    assert.match(sb.text, /93\.8%/)
    assert.match(sb.text, /16k/)

    // 二次扫描走 mtime 缓存
    const snap2 = scanner.scan({ nowMs: Date.parse('2026-11-26T09:05:05Z') })
    assert.equal(snap2.global.totalCacheRead, snap1.global.totalCacheRead)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('格式化工具函数', () => {
  assert.equal(formatTokens(950), '950')
  assert.equal(formatTokens(1540), '1.5k')
  assert.equal(formatTokens(107000), '107k')
  assert.equal(formatTokens(2_450_000), '2.45M')
  assert.equal(formatGap(45), '45s')
  assert.equal(formatGap(150), '2.5m')
})
