#!/usr/bin/env node
/**
 * 将核心日志解析引擎同步到 Sidecar 插件目录，保持两套插件逻辑完全一致。
 */
import { copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const src = join(root, 'core', 'monitor-core.mjs')
const dst = join(root, 'agy-sidecar-plugin', 'sidecars', 'cache-monitor', 'monitor-core.mjs')
copyFileSync(src, dst)
console.log(`Synced ${src} -> ${dst}`)
