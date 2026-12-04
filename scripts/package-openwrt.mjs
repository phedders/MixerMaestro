#!/usr/bin/env node
/**
 * Package the musl builds for OpenWrt devices.
 *
 * Produces portable tarballs that extract at /, plus opkg .ipk packages for
 * common aarch64 and x86_64 OpenWrt package architectures.
 *
 * Run after:
 *   BUN_TARGET=bun-linux-x64-musl bun run build:all
 *   BUN_TARGET=bun-linux-arm64-musl bun run build:all
 */
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const version = process.env.VERSION ?? '0.7.1'
const outDir = process.env.PACKAGE_DIR ?? 'dist-pkg'
mkdirSync(outDir, { recursive: true })

const targets = [
  {
    arch: 'aarch64',
    binary: 'dist-bin/mixer-maestro-linux-arm64-musl',
    packageArchs: ['aarch64_cortex-a53', 'aarch64_generic'],
  },
  {
    arch: 'x86_64',
    binary: 'dist-bin/mixer-maestro-linux-x64-musl',
    packageArchs: ['x86_64'],
  },
]

const docs = [
  ['README.md', 'README.md'],
  ['docs/proxy.md', 'proxy.md'],
  ['docs/mixers.md', 'mixers.md'],
  ['docs/wled.md', 'wled.md'],
  ['docs/openwrt.md', 'openwrt.md'],
]

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed`)
  }
}

function stage(root) {
  cpSync('packaging/config.default.json', path.join(root, 'etc/mixer-maestro/config.json'))
  cpSync(
    'mixer-maestro.example.json',
    path.join(root, 'etc/mixer-maestro/config.example.json'),
  )
  cpSync(
    'packaging/openwrt/init.d/mixer-maestro',
    path.join(root, 'etc/init.d/mixer-maestro'),
  )
  for (const [source, destination] of docs) {
    const target = path.join(root, 'usr/share/doc/mixer-maestro', destination)
    mkdirSync(path.dirname(target), { recursive: true })
    cpSync(source, target)
  }
}

function buildTarball(target) {
  if (!existsSync(target.binary)) {
    console.log(`skip openwrt ${target.arch}: ${target.binary} missing`)
    return
  }
  const staging = mkdtempSync(path.join(tmpdir(), 'mm-openwrt-'))
  const root = path.join(staging, 'root')
  mkdirSync(path.join(root, 'usr/bin'), { recursive: true })
  mkdirSync(path.join(root, 'etc/init.d'), { recursive: true })
  mkdirSync(path.join(root, 'etc/mixer-maestro'), { recursive: true })
  cpSync(target.binary, path.join(root, 'usr/bin/mixer-maestro'))
  stage(root)
  spawnSync('chmod', ['755', path.join(root, 'usr/bin/mixer-maestro')])
  spawnSync('chmod', ['755', path.join(root, 'etc/init.d/mixer-maestro')])
  spawnSync('chmod', ['600', path.join(root, 'etc/mixer-maestro/config.json')])
  spawnSync('chmod', ['644', path.join(root, 'etc/mixer-maestro/config.example.json')])
  const archive = path.join(
    outDir,
    `mixer-maestro-${version}-openwrt-${target.arch}.tar.gz`,
  )
  run('tar', ['--owner=0', '--group=0', '-czf', path.resolve(archive), '-C', root, 'etc', 'usr'])
  console.log(archive)
  rmSync(staging, { recursive: true, force: true })
}

function buildIpk(target, packageArch) {
  if (!existsSync(target.binary)) return
  const staging = mkdtempSync(path.join(tmpdir(), 'mm-ipk-'))
  const data = path.join(staging, 'data')
  const control = path.join(staging, 'control')
  mkdirSync(path.join(data, 'usr/bin'), { recursive: true })
  mkdirSync(path.join(data, 'etc/init.d'), { recursive: true })
  mkdirSync(path.join(data, 'etc/mixer-maestro'), { recursive: true })
  mkdirSync(control, { recursive: true })
  cpSync(target.binary, path.join(data, 'usr/bin/mixer-maestro'))
  stage(data)
  spawnSync('chmod', ['755', path.join(data, 'usr/bin/mixer-maestro')])
  spawnSync('chmod', ['755', path.join(data, 'etc/init.d/mixer-maestro')])
  spawnSync('chmod', ['600', path.join(data, 'etc/mixer-maestro/config.json')])
  spawnSync('chmod', ['644', path.join(data, 'etc/mixer-maestro/config.example.json')])

  const sizeKb = Math.ceil(statSync(target.binary).size / 1024)
  writeFileSync(
    path.join(control, 'control'),
    [
      'Package: mixer-maestro',
      `Version: ${version}`,
      'Depends: libstdc++',
      'Section: utils',
      'Priority: optional',
      'Maintainer: mixer-maestro contributors',
      `Architecture: ${packageArch}`,
      `Installed-Size: ${sizeKb}`,
      'Description: X32/M32 signal flow, proxy and control surface',
      ' Combined Flows, Proxy, Mixer and Surfaces UI with a single OSC',
      ' proxy connection to the console.',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(control, 'postinst'),
    [
      '#!/bin/sh',
      '[ -n "$IPKG_INSTROOT" ] && exit 0',
      'mkdir -p /var/lib/mixer-maestro',
      '/etc/init.d/mixer-maestro enable',
      '/etc/init.d/mixer-maestro restart',
      'exit 0',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(control, 'prerm'),
    [
      '#!/bin/sh',
      '[ -n "$IPKG_INSTROOT" ] && exit 0',
      '/etc/init.d/mixer-maestro stop',
      '/etc/init.d/mixer-maestro disable',
      'exit 0',
      '',
    ].join('\n'),
  )
  writeFileSync(path.join(control, 'conffiles'), '/etc/mixer-maestro/config.json\n')
  spawnSync('chmod', ['755', path.join(control, 'postinst')])
  spawnSync('chmod', ['755', path.join(control, 'prerm')])

  const controlTar = path.join(staging, 'control.tar.gz')
  const dataTar = path.join(staging, 'data.tar.gz')
  const debianBinary = path.join(staging, 'debian-binary')
  run('tar', ['--owner=0', '--group=0', '-czf', controlTar, '-C', control, '.'])
  run('tar', ['--owner=0', '--group=0', '-czf', dataTar, '-C', data, '.'])
  writeFileSync(debianBinary, '2.0\n')

  const ipk = path.join(
    outDir,
    `mixer-maestro_${version}_${packageArch}.ipk`,
  )
  run('ar', ['rc', path.resolve(ipk), debianBinary, controlTar, dataTar])
  console.log(ipk)
  rmSync(staging, { recursive: true, force: true })
}

for (const target of targets) {
  buildTarball(target)
  for (const packageArch of target.packageArchs) {
    buildIpk(target, packageArch)
  }
}
