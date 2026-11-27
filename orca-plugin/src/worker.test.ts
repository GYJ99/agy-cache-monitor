import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { resolveActiveOrcaSession } from './orca-context'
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
            codexRuntimeDir: join(root, 'codex-rt-none'),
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
            agentIdentitiesDbPath: join(root, 'no-id.db'),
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

test('跨项目切换：兼容 codex-runtime-home、超出 perAgentLimit 的老会话按需加载与多格式 workspaceId', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-project-test-'))
  try {
    const { DatabaseSync } = await import('node:sqlite')

    // 构造模拟的 Orca SQLite 库（profile-state.db、agent-session-domain.db、agent-identities.db）
    const profileDbPath = join(root, 'profile-state.db')
    const sessionDbPath = join(root, 'agent-session-domain.db')
    const identitiesDbPath = join(root, 'agent-identities.db')

    // 项目 A：Pi 老会话（故意设为较早 mtime，落在 perAgentLimit=1 之外）
    const piDir = join(root, 'pi', 'proj-alpha')
    mkdirSync(piDir, { recursive: true })
    const oldPiFile = join(piDir, '2026-11-20T01-00-00Z_pi-old-001.jsonl')
    const newPiFile = join(piDir, '2026-11-27T02-00-00Z_pi-new-002.jsonl')
    writeFileSync(
      oldPiFile,
      JSON.stringify({
        timestamp: '2026-11-20T01:00:00Z',
        type: 'message',
        message: { role: 'assistant', model: 'demo-pi', durationMs: 2000, usage: { input: 2000, cacheRead: 18000, output: 300 } },
      }) + '\n',
      'utf-8'
    )
    writeFileSync(
      newPiFile,
      JSON.stringify({
        timestamp: '2026-11-27T02:00:00Z',
        type: 'message',
        message: { role: 'assistant', model: 'demo-pi', durationMs: 2000, usage: { input: 1000, cacheRead: 9000, output: 200 } },
      }) + '\n',
      'utf-8'
    )
    utimesSync(oldPiFile, new Date('2026-11-20T01:00:00Z'), new Date('2026-11-20T01:00:00Z'))

    // 项目 B：位于 Orca codex-runtime-home 中的 Codex 会话（仅写在嵌套 handle.threadId 中）
    const codexRtDir = join(root, 'codex-rt', '2026', '11', '26')
    mkdirSync(codexRtDir, { recursive: true })
    const codexThreadId = 'demo0009-0000-4000-8000-000000000009'
    const codexFile = join(codexRtDir, `rollout-2026-11-26T08-00-00-${codexThreadId}.jsonl`)
    writeFileSync(
      codexFile,
      [
        JSON.stringify({ timestamp: '2026-11-26T08:00:00Z', type: 'turn_context', payload: { model: 'gpt-5.4-demo' } }),
        JSON.stringify({
          timestamp: '2026-11-26T08:00:05Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: { total_token_usage: { input_tokens: 40000, cached_input_tokens: 36000, output_tokens: 500 } },
          },
        }),
      ].join('\n'),
      'utf-8'
    )

    const wsAlpha = 'repo-alpha::/workspace/proj-alpha'
    const wsBeta = 'repo-beta::/workspace/proj-beta'

    const pdb = new DatabaseSync(profileDbPath)
    pdb.exec(`CREATE TABLE profile_state_document_parts (domain TEXT, part_key TEXT, payload TEXT)`)
    const insPart = pdb.prepare(`INSERT INTO profile_state_document_parts (domain, part_key, payload) VALUES ('workspaceSession', ?, ?)`)
    insPart.run(JSON.stringify(['activeGroupIdByWorktree', wsAlpha]), JSON.stringify('g-alpha'))
    insPart.run(
      JSON.stringify(['tabGroups', wsAlpha]),
      JSON.stringify([{ id: 'g-alpha', activeTabId: 'terminal-tab-1' }])
    )
    insPart.run(
      JSON.stringify(['unifiedTabs', wsAlpha]),
      JSON.stringify([
        { id: 'terminal-tab-1', contentType: 'terminal', entityId: 'term-1', label: 'zsh', lastFocusedAt: 2000 },
        {
          id: 'structured-agent-session-orca-alpha',
          contentType: 'agent-session',
          agentSessionAgent: 'pi',
          entityId: 'orca-alpha',
          label: 'Alpha Pi 会话',
          lastFocusedAt: 1500,
        },
      ])
    )
    insPart.run(JSON.stringify(['activeGroupIdByWorktree', wsBeta]), JSON.stringify('g-beta'))
    insPart.run(
      JSON.stringify(['tabGroups', wsBeta]),
      JSON.stringify([{ id: 'g-beta', activeTabId: 'structured-agent-session-orca-beta' }])
    )
    insPart.run(
      JSON.stringify(['unifiedTabs', wsBeta]),
      JSON.stringify([
        {
          id: 'structured-agent-session-orca-beta',
          contentType: 'agent-session',
          agentSessionAgent: 'codex',
          entityId: 'orca-beta',
          label: 'Beta Codex 会话',
          lastFocusedAt: 3000,
        },
      ])
    )
    insPart.run(JSON.stringify(['lastVisitedAtByWorktreeId', `local|${wsBeta}`]), '1795750000000')
    insPart.run(JSON.stringify(['lastVisitedAtByWorktreeId', `local|${wsAlpha}`]), '1795740000000')
    pdb.close()

    const sdb = new DatabaseSync(sessionDbPath)
    sdb.exec(`CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, adopted_native_id TEXT, record_json TEXT)`)
    const insSess = sdb.prepare(`INSERT INTO agent_session_records (session_id, adopted_native_id, record_json) VALUES (?, ?, ?)`)
    insSess.run('orca-alpha', oldPiFile, JSON.stringify({ provider: 'pi', conversationName: 'Alpha Pi 会话' }))
    insSess.run(
      'orca-beta',
      null,
      JSON.stringify({
        provider: 'codex',
        conversationName: 'Beta Codex 会话',
        providerHandleChain: [{ linkId: 'l1', handle: { provider: 'codex', threadId: codexThreadId } }],
      })
    )
    sdb.close()

    const idb = new DatabaseSync(identitiesDbPath)
    idb.exec(`CREATE TABLE provider_links (agent TEXT, provider_session_id TEXT, locator TEXT, orca_session_id TEXT)`)
    idb.close()

    const ctxPaths = {
      profileStateDbPath: profileDbPath,
      agentSessionDbPath: sessionDbPath,
      agentIdentitiesDbPath: identitiesDbPath,
      agySummariesDbPath: join(root, 'no-sum.db'),
    }

    // 1. 即使活动标签页是终端且 workspaceId 仅传裸路径，也能回退定位到项目 Alpha 的 Pi 会话
    const resolvedAlpha = await resolveActiveOrcaSession('/workspace/proj-alpha', ctxPaths)
    assert.equal(resolvedAlpha.workspaceId, wsAlpha)
    assert.equal(resolvedAlpha.orcaSessionId, 'orca-alpha')
    assert.equal(resolvedAlpha.provider, 'pi')
    assert.equal(resolvedAlpha.candidateIds[0], oldPiFile)

    // 2. 即使 workspaceId 为不透明 ID，也可通过 displayName 匹配项目 Beta 并从嵌套 handle.threadId 提取 threadId
    const resolvedBeta = await resolveActiveOrcaSession('opaque-ws-token', ctxPaths, { displayName: 'proj-beta' })
    assert.equal(resolvedBeta.workspaceId, wsBeta)
    assert.equal(resolvedBeta.provider, 'codex')
    assert.equal(resolvedBeta.candidateIds[0], codexThreadId)

    // 3. 启动 worker（perAgentLimit=1），验证切项目后可按需加载超出限制的老 Pi 会话与 codex-runtime-home 会话
    const host = mockHost()
    host.respond('workspace.readContext', {
      workspaceId: '/workspace/proj-alpha',
      branch: 'main',
      displayName: 'proj-alpha',
      terminals: [],
    })
    const worker = await mountWorker(
      {
        default: createActivator({
          pollMs: 0,
          perAgentLimit: 1,
          paths: {
            homeDir: root,
            antigravityCliDir: join(root, 'agy-none'),
            antigravityIdeDir: join(root, 'agy-ide-none'),
            codexDir: join(root, 'codex-empty'),
            codexRuntimeDir: join(root, 'codex-rt'),
            claudeDir: join(root, 'claude-none'),
            grokDir: join(root, 'grok-none'),
            devinDbPath: join(root, 'devin-none.db'),
            qoderCnDir: join(root, 'qoder-none'),
            piDir: join(root, 'pi'),
            opencodeDir: join(root, 'opencode-none'),
            ompDir: join(root, 'omp-none'),
          },
          orcaContextPaths: ctxPaths,
        }),
      },
      { host }
    )

    const snapAlpha = await worker.request('monitor.snapshot', { followMode: 'auto' })
    assert.equal(snapAlpha.selectedSession?.agent, 'pi')
    assert.equal(snapAlpha.selectedSession?.filePath, oldPiFile)
    assert.equal(snapAlpha.followContext?.matchedConversationId, snapAlpha.selectedSession?.id)

    // 切换到项目 Beta（使用不透明 workspaceId + displayName）
    host.respond('workspace.readContext', {
      workspaceId: 'opaque-ws-token',
      branch: 'main',
      displayName: 'proj-beta',
      terminals: [],
    })
    const snapBeta = await worker.request('monitor.refresh', { followMode: 'auto' })
    assert.equal(snapBeta.selectedSession?.agent, 'codex')
    assert.equal(snapBeta.selectedSession?.filePath, codexFile)
    assert.equal(snapBeta.followContext?.matchedConversationId, snapBeta.selectedSession?.id)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
