/**
 * AGY Cache Monitor Sidecar 后端服务（零第三方依赖，仅绑定 127.0.0.1）
 *
 * 运行模式：
 *   1. Antigravity Sidecar 模式：自动加载本机 sidecar_sdk（SidecarApp）并跟随当前会话 ID。
 *   2. 独立预览模式：`node server.mjs --standalone [--port 18765]`，纯原生 HTTP 本地服务。
 *   3. 自测模式：`node server.mjs --test`，使用临时目录完成端到端 HTTP 接口验证。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildStatusBarPayload, TranscriptScanner } from './monitor-core.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const INDEX_HTML_PATH = join(__dirname, 'index.html')

function loadIndexHtml() {
  return readFileSync(INDEX_HTML_PATH, 'utf-8')
}

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk')
  } catch {
    const home = homedir()
    const fallbacks = [
      join(home, '.gemini', 'config', 'node_modules', 'sidecar_sdk', 'index.mjs'),
      join(home, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'),
    ]
    for (const candidate of fallbacks) {
      if (existsSync(candidate)) {
        return await import(pathToFileURL(candidate).href)
      }
    }
    throw new Error('未找到 sidecar_sdk，请确认 Antigravity 已安装，或使用 --standalone 模式运行')
  }
}

function buildApiResponse(scanner, querySessionId, activeConvId) {
  const targetId = querySessionId || activeConvId || null
  const snapshot = scanner.scan({ selectedSessionId: targetId })
  const statusBar = buildStatusBarPayload(snapshot)
  return {
    ...snapshot,
    activeConversationId: activeConvId || null,
    statusBar,
  }
}

export function createStandaloneServer(options = {}) {
  const scanner = new TranscriptScanner({ brainDirs: options.brainDirs })
  const defaultConvId = options.activeConversationId || null

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(loadIndexHtml())
      return
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/snapshot') {
      const sid = reqUrl.searchParams.get('sessionId') || ''
      const payload = buildApiResponse(scanner, sid, defaultConvId)
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(payload))
      return
    }

    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'not_found' }))
  })

  return server
}

async function runSelfTest() {
  const root = mkdtempSync(join(tmpdir(), 'agy-sidecar-test-'))
  const convId = 'deadbeef-1111-2222-3333-444455556666'
  const convDir = join(root, convId, '.system_generated', 'logs')
  mkdirSync(convDir, { recursive: true })
  writeFileSync(
    join(convDir, 'transcript.jsonl'),
    [
      JSON.stringify({
        step_index: 1,
        created_at: '2026-11-26T09:00:00Z',
        model: 'model-a',
        input_tokens: 21000,
        cache_read_tokens: 0,
        output_tokens: 600,
      }),
      JSON.stringify({
        step_index: 2,
        created_at: '2026-11-26T09:00:18Z',
        model: 'model-a',
        input_tokens: 1800,
        cache_read_tokens: 21000,
        output_tokens: 900,
      }),
    ].join('\n'),
    'utf-8'
  )

  const server = createStandaloneServer({
    brainDirs: [{ dir: root, source: 'IDE' }],
    activeConversationId: convId,
  })

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    assert.ok(port > 0, '服务器监听端口有效')

    const htmlRes = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(htmlRes.status, 200)
    const html = await htmlRes.text()
    assert.ok(html.includes('AGY 缓存监控'), '首页 HTML 正确返回')

    const apiRes = await fetch(`http://127.0.0.1:${port}/api/snapshot`)
    assert.equal(apiRes.status, 200)
    const data = await apiRes.json()
    assert.equal(data.global.sessionCount, 1)
    assert.equal(data.global.nonFirstHitRate, 92.1)
    assert.equal(data.selectedSession.shortId, 'deadbeef')
    assert.equal(data.selectedSession.turns.length, 2)
    assert.equal(data.statusBar.tone, 'success')

    console.log('[agy-sidecar-monitor --test] PASS (HTML 200 + API snapshot 92.1% hit rate)')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
}

async function main() {
  if (process.argv.includes('--test')) {
    await runSelfTest()
    return
  }

  const forceStandalone = process.argv.includes('--standalone')
  const hasSidecarEnv =
    Boolean(process.env.ANTIGRAVITY_LS_ADDRESS) &&
    Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN) &&
    Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT)

  if (!forceStandalone && hasSidecarEnv) {
    const { SidecarApp, Response } = await loadSidecarSdk()
    const app = new SidecarApp()
    const scanner = new TranscriptScanner()

    app.page('/', () => {
      return new Response(loadIndexHtml(), {
        contentType: 'text/html; charset=utf-8',
        headers: { 'Cache-Control': 'no-store' },
      })
    })

    app.api(
      '/api/snapshot',
      (data) => {
        const sid = typeof data?.sessionId === 'string' ? data.sessionId : ''
        return buildApiResponse(scanner, sid, app.config?.conversationId || '')
      },
      'GET'
    )

    app.api('/health', () => ({ ok: true }), 'GET')
    await app.run()
    return
  }

  // 独立本地模式（127.0.0.1，纯只读）
  const portIdx = process.argv.indexOf('--port')
  const port = portIdx >= 0 && process.argv[portIdx + 1] ? Number(process.argv[portIdx + 1]) : 18765
  const server = createStandaloneServer()
  server.listen(port, '127.0.0.1', () => {
    console.log(`[AGY Cache Monitor] Standalone UI running at http://127.0.0.1:${port}/`)
  })
}

if (process.argv[1] && __filename === fileURLToPath(pathToFileURL(process.argv[1]).href)) {
  main().catch((err) => {
    console.error('[AGY Cache Monitor] Fatal error:', err)
    process.exit(1)
  })
}
