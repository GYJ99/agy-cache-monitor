import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { DailyFxRateProvider } from './fx'
import { createUsageActivator } from './worker'

test('采集多智能体日志并正确计算今日/7天/30天/全部与双币种费用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-usage-insights-test-'))
  try {
    const now = Date.now()
    const todayIso = new Date(now - 60_000).toISOString()
    const daysAgo10Iso = new Date(now - 10 * 86_400_000).toISOString()
    const daysAgo45Iso = new Date(now - 45 * 86_400_000).toISOString()

    // 1. Claude Code（今日）
    const claudeDir = join(root, 'claude', 'proj1')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      join(claudeDir, 'sess-c1.jsonl'),
      JSON.stringify({
        timestamp: todayIso,
        requestId: 'req-1',
        message: {
          id: 'msg-1',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 10000,
            cache_read_input_tokens: 90000,
            cache_creation_input_tokens: 0,
            output_tokens: 2000,
          },
        },
      }) + '\n',
      'utf-8'
    )

    // 2. Codex（10天前）
    const codexDir = join(root, 'codex', '2026')
    mkdirSync(codexDir, { recursive: true })
    writeFileSync(
      join(codexDir, 'rollout-1.jsonl'),
      [
        JSON.stringify({ timestamp: daysAgo10Iso, type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
        JSON.stringify({
          timestamp: daysAgo10Iso,
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 50000,
                cached_input_tokens: 40000,
                cache_write_input_tokens: 0,
                output_tokens: 1000,
              },
            },
          },
        }),
      ].join('\n'),
      'utf-8'
    )

    // 3. Antigravity（今日）
    const agyDir = join(root, 'agy', 'conv-1', '.system_generated', 'logs')
    mkdirSync(agyDir, { recursive: true })
    writeFileSync(
      join(agyDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        created_at: todayIso,
        model: 'gemini-4-neon-high',
        input_tokens: 5000,
        cache_read_tokens: 45000,
        output_tokens: 1500,
      }) + '\n',
      'utf-8'
    )

    // 4. Grok（45天前，带原生 costUsdTicks）
    const grokDir = join(root, 'grok', 'ws', 'sess-g1')
    mkdirSync(grokDir, { recursive: true })
    writeFileSync(
      join(grokDir, 'updates.jsonl'),
      JSON.stringify({
        timestamp: Math.floor(Date.parse(daysAgo45Iso) / 1000),
        params: {
          update: {
            sessionUpdate: 'turn_completed',
            usage: {
              inputTokens: 100000,
              cachedReadTokens: 80000,
              cacheCreationTokens: 0,
              outputTokens: 3000,
              modelCalls: 2,
              costUsdTicks: 1500000000, // $0.15
              modelUsage: {
                'grok-4.7-build-fast': {
                  inputTokens: 100000,
                  cachedReadTokens: 80000,
                  cacheCreationTokens: 0,
                  outputTokens: 3000,
                  modelCalls: 2,
                  costUsdTicks: 1500000000,
                },
              },
            },
          },
        },
      }) + '\n',
      'utf-8'
    )

    // 5. Qoder CN + Pi（今日）
    const qoderDir = join(root, 'qoder', 'p1')
    mkdirSync(qoderDir, { recursive: true })
    writeFileSync(
      join(qoderDir, 'q1.jsonl'),
      JSON.stringify({
        timestamp: todayIso,
        type: 'assistant',
        message: {
          id: 'qm-1',
          model: 'DeepSeek-V4-Flash',
          usage: { input_tokens: 20000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 0, output_tokens: 500 },
        },
      }) + '\n',
      'utf-8'
    )

    const piDir = join(root, 'pi', 'ws1')
    mkdirSync(piDir, { recursive: true })
    writeFileSync(
      join(piDir, 'p1.jsonl'),
      JSON.stringify({
        timestamp: todayIso,
        type: 'message',
        message: {
          role: 'assistant',
          model: 'qwen3.8-pi',
          usage: { input: 8000, cacheRead: 2000, cacheWrite: 0, output: 400, cost: { total: 0 } },
        },
      }) + '\n',
      'utf-8'
    )

    const host = mockHost({})
    const worker = await mountWorker(
      {
        default: createUsageActivator({
          pollMs: 0,
          fxOptions: {
            cachePath: join(root, 'fx-cache.json'),
            fetcher: async () =>
              new Response(JSON.stringify({ rates: { CNY: 6.68 } }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
          },
          paths: {
            homeDir: root,
            claudeDir: join(root, 'claude'),
            codexDir: join(root, 'codex'),
            antigravityCliDir: join(root, 'agy'),
            antigravityIdeDir: join(root, 'agy-ide-missing'),
            grokDir: join(root, 'grok'),
            devinDbPath: join(root, 'missing-devin.db'),
            qoderCnDir: join(root, 'qoder'),
            piDir: join(root, 'pi'),
            opencodeDir: join(root, 'opencode-missing'),
            cursorVscdbPath: join(root, 'missing-cursor.vscdb'),
            ompDir: join(root, 'omp-missing'),
          },
        }),
      },
      { host }
    )

    // 今日范围：包含 Claude(102k) + Antigravity(51.5k) + Qoder(30.5k) + Pi(10.4k) = 194,400
    const rToday = await worker.request('usage.report', { range: 'today', usdToCny: 7.2 })
    assert.equal(rToday.summary.processedTokens, 194400)
    assert.equal(rToday.summary.todayTokens, 194400)
    assert.ok(rToday.summary.costUsd > 0)
    assert.ok(Math.abs(rToday.summary.costCny - rToday.summary.costUsd * 7.2) < 0.05)

    // 近 30 天：多出 Codex(51k) = 245,400
    const r30d = await worker.request('usage.report', { range: '30d', usdToCny: 7.2 })
    assert.equal(r30d.summary.processedTokens, 245400)
    assert.equal(r30d.daily.length, 30)

    // 全部：多出 Grok(103k) = 348,400，且 Grok 使用原生费用 $0.15
    const rAll = await worker.request('usage.report', { range: 'all', usdToCny: 7.2 })
    assert.equal(rAll.summary.processedTokens, 348400)
    const grokBucket = rAll.agents.find((a) => a.id === 'grok')
    assert.equal(grokBucket?.costUsd, 0.15)

    // 严格 JSON 值校验：确保任意层级均无 undefined / NaN / Infinity
    const assertStrictJson = (val: unknown, path = 'root'): void => {
      assert.notEqual(val, undefined, `unexpected undefined at ${path}`)
      if (typeof val === 'number') {
        assert.ok(Number.isFinite(val), `non-finite number at ${path}`)
      } else if (Array.isArray(val)) {
        val.forEach((item, idx) => assertStrictJson(item, `${path}[${idx}]`))
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val)) {
          assertStrictJson(v, `${path}.${k}`)
        }
      }
    }
    assertStrictJson(rToday)
    assertStrictJson(r30d)
    assertStrictJson(rAll)

    // 固定排序校验：选择单个智能体时，agents 与 filterChips 的顺序保持固定，且 filterChips 数字不跳动/不清零
    const orderAll = rAll.filterChips.map((c) => c.id)
    const rOnlyGrok = await worker.request('usage.report', { range: 'all', agents: ['grok'], usdToCny: null })
    assert.deepEqual(rOnlyGrok.filterChips.map((c) => c.id), orderAll)
    assert.deepEqual(rOnlyGrok.agents.map((a) => a.id), orderAll)
    assert.equal(rOnlyGrok.filterChips.find((c) => c.id === 'codex')?.rangeTokens, 51000)
    assert.equal(rOnlyGrok.usdToCny, 6.68)

    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('DailyFxRateProvider 同一自然日仅联网请求一次，跨天后才重新拉取', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-fx-test-'))
  try {
    let fetchCalls = 0
    const provider = new DailyFxRateProvider({
      cachePath: join(root, 'fx-cache.json'),
      fetcher: async () => {
        fetchCalls += 1
        return new Response(JSON.stringify({ rates: { CNY: fetchCalls === 1 ? 6.6782 : 6.7123 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })

    const day1Morning = Date.parse('2026-11-26T02:00:00Z')
    const day1Night = Date.parse('2026-11-26T12:00:00Z')
    const day2Morning = Date.parse('2026-11-27T02:00:00Z')

    const r1 = await provider.getRate(day1Morning)
    assert.equal(r1.rate, 6.6782)
    assert.equal(r1.source, 'live')
    assert.equal(fetchCalls, 1)

    const r2 = await provider.getRate(day1Night)
    assert.equal(r2.rate, 6.6782)
    assert.equal(r2.source, 'cache')
    assert.equal(fetchCalls, 1)

    const r3 = await provider.getRate(day2Morning)
    assert.equal(r3.rate, 6.7123)
    assert.equal(r3.source, 'live')
    assert.equal(fetchCalls, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
