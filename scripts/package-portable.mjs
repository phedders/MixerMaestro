#!/usr/bin/env node
/**
 * Package the combined binary as portable archives.
 * Run after cross-compiling the targets (see docs/packaging.md).
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const version = process.env.VERSION ?? '0.7.10'
const outDir = process.env.PACKAGE_DIR ?? 'dist-pkg'
mkdirSync(outDir, { recursive: true })

const targets = [
  {
    platform: 'linux',
    arch: 'amd64',
    binary: 'dist-bin/mixer-maestro',
    name: 'mixer-maestro',
    archive: 'tar.gz',
  },
  {
    platform: 'linux',
    arch: 'arm64',
    binary: 'dist-bin/mixer-maestro-linux-arm64',
    name: 'mixer-maestro',
    archive: 'tar.gz',
  },
  {
    platform: 'windows',
    arch: 'amd64',
    binary: 'dist-bin/mixer-maestro-windows-x64.exe',
    name: 'mixer-maestro.exe',
    archive: 'zip',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    binary: 'dist-bin/mixer-maestro-darwin-arm64',
    name: 'mixer-maestro',
    archive: 'tar.gz',
  },
  {
    platform: 'darwin',
    arch: 'amd64',
    binary: 'dist-bin/mixer-maestro-darwin-x64',
    name: 'mixer-maestro',
    archive: 'tar.gz',
  },
]

const docs = [
  'README.md',
  'mixer-maestro.example.json',
  'docs/proxy.md',
  'docs/surfaces.md',
  'docs/packaging.md',
  'docs/mixer-maestro.md',
  'docs/mixers.md',
  'docs/wled.md',
  'docs/openwrt.md',
]

for (const target of targets) {
  if (!existsSync(target.binary)) {
    console.log(`skip ${target.platform}/${target.arch}: ${target.binary} missing`)
    continue
  }

  const staging = mkdtempSync(path.join(tmpdir(), 'mixer-maestro-'))
  const root = path.join(staging, `mixer-maestro-${target.platform}-${target.arch}`)
  mkdirSync(root, { recursive: true })
  cpSync(target.binary, path.join(root, target.name))
  if (target.platform !== 'windows') {
    spawnSync('chmod', ['755', path.join(root, target.name)])
  }
  for (const doc of docs) {
    const destination = path.join(root, doc)
    mkdirSync(path.dirname(destination), { recursive: true })
    cpSync(doc, destination)
  }

  const base = `mixer-maestro-${version}-${target.platform}-${target.arch}`
  if (target.archive === 'zip') {
    const zip = path.join(outDir, `${base}.zip`)
    const result = spawnSync('zip', ['-qr', path.resolve(zip), '.'], {
      cwd: root,
      stdio: 'inherit',
    })
    if (result.status !== 0) throw new Error(`zip failed for ${base}`)
    console.log(zip)
  } else {
    const archive = path.join(outDir, `${base}.tar.gz`)
    const result = spawnSync(
      'tar',
      ['-czf', path.resolve(archive), '-C', path.dirname(root), path.basename(root)],
      { stdio: 'inherit' },
    )
    if (result.status !== 0) throw new Error(`tar failed for ${base}`)
    console.log(archive)
  }

  rmSync(staging, { recursive: true, force: true })
}
