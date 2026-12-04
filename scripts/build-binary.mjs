#!/usr/bin/env node
/**
 * Proxy-only Bun binary.
 *
 * The combined artifact is built by `bun run build:all` (scripts/build-all-binary.mjs)
 * and includes both apps. This script is kept for a small proxy-only binary.
 *
 *   bun run build && bun scripts/build-binary.mjs
 *   BUN_TARGET=bun-linux-arm64 bun scripts/build-binary.mjs
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const target = process.env.BUN_TARGET
const entry = process.env.BUN_ENTRY ?? 'apps/proxy/server/index.ts'
const outfile =
  process.env.BUN_OUTFILE ??
  (target ? `dist-bin/mixer-maestro-proxy-${target.replace(/^bun-/, '')}` : 'dist-bin/mixer-maestro-proxy')

mkdirSync('dist-bin', { recursive: true })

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
  entry,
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
