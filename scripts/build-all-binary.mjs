#!/usr/bin/env node
/**
 * Build one Bun binary for both apps:
 *   port 8090 — Flows bridge + UI
 *   port 8091 — Proxy + UI
 *
 *   bun run build:all
 *   BUN_TARGET=bun-linux-arm64 bun run build:all
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const target = process.env.BUN_TARGET
const suffix = target ? `-${target.replace(/^bun-/, '')}` : ''
const outfile =
  process.env.BUN_OUTFILE ?? `dist-bin/mixer-maestro${suffix}`

mkdirSync('dist-bin', { recursive: true })

// Mixer's page is served from this generated map. Flows is bundled by Bun
// from index.html; embedding everything keeps both asset sets current after
// the Vite build.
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
const version = process.env.VERSION
if (version) {
  args.push(
    '--define',
    `process.env.npm_package_version=${JSON.stringify(version)}`,
  )
}

const build = spawnSync('bun', args, {
  stdio: 'inherit',
  env: process.env,
})
if (build.status !== 0) process.exit(build.status ?? 1)

console.log(`\nBuilt ${outfile}`)
