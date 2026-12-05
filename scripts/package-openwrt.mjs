#!/usr/bin/env node
/**
 * Package the musl builds for OpenWrt devices.
 *
 * Produces portable tarballs that extract at /, plus opkg .ipk packages for
 * OpenWrt 23.05/24.10 and apk .apk packages for OpenWrt 25.12+ on common
 * aarch64 and x86_64 package architectures. APK generation needs Docker.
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

const version = process.env.VERSION ?? '0.7.13'
const outDir = process.env.PACKAGE_DIR ?? 'dist-pkg'
mkdirSync(outDir, { recursive: true })

const hasDocker =
  spawnSync('docker', ['--version'], { stdio: 'ignore' }).status === 0
if (!hasDocker && process.env.REQUIRE_APK === '1') {
  throw new Error('Docker is required to build OpenWrt .apk packages')
}
if (!hasDocker) {
  console.warn('skip OpenWrt .apk packages: Docker is not available')
}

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
      'Depends: libstdcpp',
      'License: AGPL-3.0-or-later',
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
  // OpenWrt's opkg expects a gzipped tar (not an ar archive) containing
  // debian-binary, data.tar.gz and control.tar.gz at the top level.
  run('tar', [
    '--owner=0',
    '--group=0',
    '-czf',
    path.resolve(ipk),
    '-C',
    staging,
    './debian-binary',
    './data.tar.gz',
    './control.tar.gz',
  ])
  console.log(ipk)
  rmSync(staging, { recursive: true, force: true })
}

function buildApk(target, packageArch) {
  if (!existsSync(target.binary)) return
  const staging = mkdtempSync(path.join(tmpdir(), 'mm-apk-'))
  const root = path.join(staging, 'root')
  const scripts = path.join(staging, 'scripts')
  mkdirSync(path.join(root, 'usr/bin'), { recursive: true })
  mkdirSync(path.join(root, 'etc/init.d'), { recursive: true })
  mkdirSync(path.join(root, 'etc/mixer-maestro'), { recursive: true })
  mkdirSync(path.join(root, 'lib/apk/packages'), { recursive: true })
  mkdirSync(scripts, { recursive: true })
  cpSync(target.binary, path.join(root, 'usr/bin/mixer-maestro'))
  stage(root)
  writeFileSync(
    path.join(root, 'lib/apk/packages/mixer-maestro.conffiles'),
    '/etc/mixer-maestro/config.json\n',
  )
  spawnSync('chmod', ['755', path.join(root, 'usr/bin/mixer-maestro')])
  spawnSync('chmod', ['755', path.join(root, 'etc/init.d/mixer-maestro')])
  spawnSync('chmod', ['600', path.join(root, 'etc/mixer-maestro/config.json')])
  spawnSync('chmod', ['644', path.join(root, 'etc/mixer-maestro/config.example.json')])

  const postInstall = path.join(scripts, 'post-install')
  const preDeinstall = path.join(scripts, 'pre-deinstall')
  writeFileSync(
    postInstall,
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
    preDeinstall,
    [
      '#!/bin/sh',
      '[ -n "$IPKG_INSTROOT" ] && exit 0',
      '/etc/init.d/mixer-maestro stop',
      '/etc/init.d/mixer-maestro disable',
      'exit 0',
      '',
    ].join('\n'),
  )
  spawnSync('chmod', ['755', postInstall])
  spawnSync('chmod', ['755', preDeinstall])

  const filename = `mixer-maestro_${version}_${packageArch}.apk`
  const output = path.resolve(outDir)
  const info = [
    ['name', 'mixer-maestro'],
    ['version', version],
    ['description', 'X32/M32 signal flow, proxy and control surface'],
    ['arch', packageArch],
    ['license', 'AGPL-3.0-or-later'],
    ['origin', 'mixer-maestro'],
    ['maintainer', 'mixer-maestro contributors'],
    ['url', 'https://github.com/phedders/MixerMaestro'],
    ['depends', 'libstdcpp'],
  ]
  const args = ['mkpkg', '-F', '/work', '-o', `/out/${filename}`]
  for (const [key, value] of info) args.push('-I', `${key}:${value}`)
  args.push(
    '-s',
    'post-install:/scripts/post-install',
    '-s',
    'pre-deinstall:/scripts/pre-deinstall',
  )
  const quoted = args.map((value) => `'${value.replaceAll("'", `'\\''`)}'`).join(' ')
  const uid = process.getuid?.() ?? 0
  const gid = process.getgid?.() ?? 0
  run('docker', [
    'run',
    '--rm',
    '-v',
    `${root}:/src:ro`,
    '-v',
    `${output}:/out`,
    '-v',
    `${scripts}:/scripts:ro`,
    'alpine:3.23',
    'sh',
    '-c',
    `cp -a /src /work && chown -R 0:0 /work && apk ${quoted} && chown ${uid}:${gid} /out/${filename}`,
  ])
  console.log(path.join(outDir, filename))
  rmSync(staging, { recursive: true, force: true })
}

for (const target of targets) {
  buildTarball(target)
  for (const packageArch of target.packageArchs) {
    buildIpk(target, packageArch)
    if (hasDocker) buildApk(target, packageArch)
  }
}
