#!/usr/bin/env node
/**
 * Build one Bun binary for both apps:
 *   port 8090 — x32-flows bridge + UI
 *   port 8091 — xremote-switch proxy + UI
 *
 *   bun run build:all
 *   BUN_TARGET=bun-linux-arm64 bun run build:all
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const target = process.env.BUN_TARGET
const suffix = target ? `-${target.replace(/^bun-/, '')}` : ''
const outfile =
  process.env.BUN_OUTFILE ?? `dist-bin/x32-flows${suffix}`

mkdirSync('dist-bin', { recursive: true })

// xremote's page is served from this generated map. The flow UI is bundled by
// Bun from index.html, but embedding everything keeps the xremote asset set
// current after the Vite build.
const embed = spawnSync('bun', ['scripts/embed-assets.mjs'], {
  stdio: 'inherit',
  env: process.env,
})
if (embed.status !== 0) process.exit(embed.status ?? 1)

const args = [
  'build',
  '--compile',
  '--minify',
  '--sourcemap',
  'server/all.ts',
  '--outfile',
  outfile,
]
if (target) args.push('--target', target)

const build = spawnSync('bun', args, {
  stdio: 'inherit',
  env: process.env,
})
if (build.status !== 0) process.exit(build.status ?? 1)

console.log(`\nBuilt ${outfile}`)
