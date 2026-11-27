import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createActivator } from './worker'

test('worker 兼容多智能体、计算每轮速度并在切换窗口时自动同步', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-multi-cache-test-'))
  try {
    // 1. Antigravity 会话（含相邻 step 时间戳用于计算速度）
    const agyId = '11111111-aaaa-bbbb-cccc-ddddeeeeffff'
    const agyDir = join(root, 'agy', agyId, '.system_generated', 'logs')
    mkdirSync(agyDir, { recursive: true })
    writeFileSync(
      join(agyDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-27T01:00:00Z',
          model: 'gemini-4',
          input_tokens: 18000,
          cache_read_tokens: 0,
          output_tokens: 500,
        }),
        JSON.stringify({
          step_index: 2,
          type: 'TOOL_RESULT',
          created_at: '2026-11-27T01:00:05Z',
        }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-27T01:00:10Z',
          model: 'gemini-4',
          input_tokens: 2000,
          cache_read_tokens: 18000,
          output_tokens: 600,
        }),
        JSON.stringify({
          step_index: 4,
          type: 'TOOL_RESULT',
          created_at: '2026-11-27T01:00:16Z',
        }),
      ].join('\n'),
      'utf-8'
    )

    // 2. Pi 会话（含原生 durationMs）
    const piDir = join(root, 'pi', 'ws1')
    mkdirSync(piDir, { recursive: true })
    const piFile = join(piDir, '2026-11-27T01-05-00Z_pi-sess-001.jsonl')
    writeFileSync(
      piFile,
      [
        JSON.stringify({
          timestamp: '2026-11-27T01:05:00Z',
          type: 'message',
          message: {
            role: 'assistant',
            model: 'qwen3.8-pi',
            durationMs: 4000,
            usage: { input: 10000, cacheRead: 0, output: 400 },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-27T01:05:20Z',
          type: 'message',
          message: {
            role: 'assistant',
            model: 'qwen3.8-pi',
            durationMs: 5000,
            usage: { input: 1000, cacheRead: 10000, output: 600 },
          },
        }),
      ].join('\n'),
      'utf-8'
    )

    // 3. Grok 会话（含原生 apiDurationMs）
    const grokId = 'demo0002-0000-4000-8000-000000000002'
    const grokDir = join(root, 'grok', 'ws', grokId)
    mkdirSync(grokDir, { recursive: true })
    writeFileSync(
      join(grokDir, 'updates.jsonl'),
      JSON.stringify({
        timestamp: 1795744000,
        params: {
          update: {
            sessionUpdate: 'turn_completed',
            usage: {
              inputTokens: 50000,
              cachedReadTokens: 45000,
              outputTokens: 1000,
              apiDurationMs: 10000,
              modelUsage: { 'grok-4.7-build-fast': {} },
            },
          },
        },
      }) + '\n',
      'utf-8'
    )

    let activeState = {
      provider: 'antigravity',
      candidateIds: [agyId],
    }

    const host = mockHost({})
    const worker = await mountWorker(
      {
        default: createActivator({
          pollMs: 0,
          paths: {
            homeDir: root,
            antigravityCliDir: join(root, 'agy'),
            antigravityIdeDir: join(root, 'agy-ide-none'),
            codexDir: join(root, 'codex-none'),
            claudeDir: join(root, 'claude-none'),
            grokDir: join(root, 'grok'),
            devinDbPath: join(root, 'devin-none.db'),
            qoderCnDir: join(root, 'qoder-none'),
            piDir: join(root, 'pi'),
            opencodeDir: join(root, 'opencode-none'),
            ompDir: join(root, 'omp-none'),
          },
          orcaContextPaths: {
            agySummariesDbPath: join(root, 'no-sum.db'),
            agentSessionDbPath: join(root, 'no-sess.db'),
            profileStateDbPath: join(root, 'no-prof.db'),
          },
          resolveActiveSession: async (wsId) => ({
            workspaceId: wsId ?? 'ws-1',
            orcaSessionId: 'orca-1',
            provider: activeState.provider,
            nativeConversationId: activeState.candidateIds[0] ?? null,
            candidateIds: activeState.candidateIds,
            title: '测试会话',
          }),
        }),
      },
      { host }
    )

    // 1. 当前窗口为 Antigravity：命中 agyId，且算出每轮速度（500/5s=100 t/s, 600/6s=100 t/s）
    const s1 = await worker.request('monitor.snapshot', { followMode: 'auto' })
    assert.equal(s1.selectedSession?.agent, 'antigravity')
    assert.equal(s1.selectedSession?.id, agyId)
    assert.equal(s1.selectedSession?.turns[0].tokensPerSec, 100)
    assert.equal(s1.selectedSession?.turns[1].tokensPerSec, 100)

    // 2. 切到 Pi 窗口（通过文件路径匹配）：自动同步到 Pi 会话，速度 600/5s = 120 t/s
    activeState = { provider: 'pi', candidateIds: [piFile] }
    const s2 = await worker.request('monitor.refresh', { followMode: 'auto' })
    assert.equal(s2.selectedSession?.agent, 'pi')
    assert.equal(s2.selectedSession?.latestTurn.tokensPerSec, 120)

    // 3. 切到 Grok 窗口：自动同步到 Grok 会话，速度 1000/10s = 100 t/s
    activeState = { provider: 'grok', candidateIds: [grokId] }
    const s3 = await worker.request('monitor.refresh', { followMode: 'auto' })
    assert.equal(s3.selectedSession?.agent, 'grok')
    assert.equal(s3.selectedSession?.latestTurn.tokensPerSec, 100)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
