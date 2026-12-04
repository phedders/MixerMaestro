import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  loadConfig,
  parseCidr,
  parseHostPort,
} from '../apps/proxy/server/config.ts'

function withConfig(text: string): { dir: string; file: string; cleanup(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'xremote-config-'))
  const file = path.join(dir, 'mixer-maestro.config.json')
  writeFileSync(file, text)
  return {
    dir,
    file,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('parses desk addresses and CIDRs', () => {
  assert.deepEqual(parseHostPort('192.168.1.100'), {
    host: '192.168.1.100',
    port: 10023,
  })
  assert.deepEqual(parseHostPort('mixer.local:10024'), {
    host: 'mixer.local',
    port: 10024,
  })
  assert.deepEqual(parseHostPort('[::1]:10023'), { host: '::1', port: 10023 })
  assert.throws(() => parseHostPort('mixer:not-a-port'))

  assert.deepEqual(parseCidr('192.168.1.0/24'), {
    address: '192.168.1.0',
    prefix: 24,
    family: 'ipv4',
  })
  assert.deepEqual(parseCidr('10.0.0.5'), {
    address: '10.0.0.5',
    prefix: 32,
    family: 'ipv4',
  })
  assert.deepEqual(parseCidr('2001:db8::/32'), {
    address: '2001:db8::',
    prefix: 32,
    family: 'ipv6',
  })
  assert.equal(parseCidr('192.168.1.0/33'), null)
  assert.equal(parseCidr('not-a-cidr'), null)
})

test('loads a demo configuration with users and ACL', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      webPort: 0,
      oscPort: 0,
      defaultRole: 'viewer',
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [
        { name: 'admin', role: 'admin', token: 'admin-token-123' },
        { name: 'op', role: 'operator', token: 'operator-token-123' },
      ],
      acl: [
        { cidr: '192.168.1.0/24', role: 'operator', label: 'studio' },
      ],
      clients: [],
    }),
  )
  t.after(fixture.cleanup)

  const loaded = loadConfig(fixture.file)
  assert.equal(loaded.source, fixture.file)
  assert.equal(loaded.generatedAdminToken, undefined)
  assert.equal(loaded.config.deskMode, 'demo')
  assert.equal(loaded.config.webPort, 0)
  assert.equal(loaded.config.oscPort, 0)
  assert.equal(loaded.config.users.length, 2)
  assert.deepEqual(loaded.config.acl, [
    { cidr: '192.168.1.0/24', role: 'operator', label: 'studio' },
  ])
})

test('parses remembered desks and auto-connect flags', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      deskHistory: [
        {
          host: '192.168.1.50',
          port: 10023,
          autoConnect: true,
          name: 'FOH',
          model: 'X32',
          lastConnectedAt: 1700000000000,
        },
        { host: '192.168.1.50', port: 10023, autoConnect: false },
        { host: '192.168.1.60', port: 10024, autoConnect: false },
      ],
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
    }),
  )
  t.after(fixture.cleanup)

  const loaded = loadConfig(fixture.file)
  assert.deepEqual(loaded.config.deskHistory, [
    {
      host: '192.168.1.50',
      port: 10023,
      autoConnect: true,
      name: 'FOH',
      model: 'X32',
      lastConnectedAt: 1700000000000,
    },
    { host: '192.168.1.60', port: 10024, autoConnect: false },
  ])
})

test('defaults a configured live desk to auto-connect once', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: '192.168.1.50:10024',
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
    }),
  )
  t.after(fixture.cleanup)

  const loaded = loadConfig(fixture.file)
  assert.deepEqual(loaded.config.deskHistory, [
    { host: '192.168.1.50', port: 10024, autoConnect: true },
  ])
})

test('rejects an invalid remembered desk', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      deskHistory: [{ host: '192.168.1.50', port: 70000 }],
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
    }),
  )
  t.after(fixture.cleanup)
  assert.throws(() => loadConfig(fixture.file), /deskHistory\[0\]\.port/)
})

test('generates an admin token when no users are configured', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      sessionSecret: 'a-sufficiently-long-test-secret',
    }),
  )
  t.after(fixture.cleanup)

  const loaded = loadConfig(fixture.file)
  assert.ok(loaded.generatedAdminToken)
  assert.ok((loaded.generatedAdminToken ?? '').length >= 16)
  const admin = loaded.config.users.find((user) => user.role === 'admin')
  assert.ok(admin)
  assert.equal(admin?.token, loaded.generatedAdminToken)
})

test('rejects invalid roles, ports and duplicate users', (t) => {
  const cases = [
    { desk: 'demo', defaultRole: 'superuser' },
    { desk: 'demo', oscPort: 70000 },
    {
      desk: 'demo',
      users: [
        { name: 'same', role: 'admin', token: 'token-123456' },
        { name: 'same', role: 'viewer', token: 'token-654321' },
      ],
    },
    { desk: 'demo', users: [{ name: 'short', role: 'admin', token: 'x' }] },
    { desk: 'demo', acl: [{ cidr: 'not-a-cidr', role: 'operator' }] },
  ]

  for (const [index, body] of cases.entries()) {
    const fixture = withConfig(JSON.stringify(body))
    t.after(fixture.cleanup)
    assert.throws(
      () => loadConfig(fixture.file),
      /./,
      `case ${index} should be rejected`,
    )
  }
})

test('a live configuration needs a desk address', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      deskMode: 'live',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
      sessionSecret: 'a-sufficiently-long-test-secret',
    }),
  )
  t.after(fixture.cleanup)
  assert.throws(() => loadConfig(fixture.file), /no desk configured/)
})

test('accepts the full X32 meter bank range', (t) => {
  const fixture = withConfig(
    JSON.stringify({ desk: 'demo', meterBanks: [0, 1, 15] }),
  )
  t.after(fixture.cleanup)
  assert.deepEqual(loadConfig(fixture.file).config.meterBanks, [0, 1, 15])

  const invalid = withConfig(
    JSON.stringify({ desk: 'demo', meterBanks: [0, 16] }),
  )
  t.after(invalid.cleanup)
  assert.throws(() => loadConfig(invalid.file), /0 to 15/)
})

test('parses advertised identity overrides', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      advertiseHost: '192.0.2.55',
      advertiseName: 'FOH Proxy',
      advertiseModel: 'X32-PROXY',
    }),
  )
  t.after(fixture.cleanup)
  const { config } = loadConfig(fixture.file)
  assert.equal(config.advertiseHost, '192.0.2.55')
  assert.equal(config.advertiseName, 'FOH Proxy')
  assert.equal(config.advertiseModel, 'X32-PROXY')
})

test('uses X-Air ports by default', (t) => {
  const fixture = withConfig(
    JSON.stringify({ mixer: 'xair', desk: '192.0.2.20' }),
  )
  t.after(fixture.cleanup)
  const { config } = loadConfig(fixture.file)
  assert.equal(config.mixer, 'xair')
  assert.equal(config.deskPort, 10024)
  assert.equal(config.oscPort, 10024)
})

test('parses multiple OSC listener addresses', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      oscListeners: ['127.0.0.1:12345', '[::1]:12346'],
    }),
  )
  t.after(fixture.cleanup)
  assert.deepEqual(loadConfig(fixture.file).config.oscListeners, [
    '127.0.0.1:12345',
    '[::1]:12346',
  ])
})

test('parses WLED output settings', (t) => {
  const fixture = withConfig(
    JSON.stringify({
      desk: 'demo',
      wled: {
        enabled: true,
        host: '192.0.2.50',
        protocol: 'ddp',
        leds: 120,
        sources: [
          { kind: 'channel', index: 4 },
          { kind: 'bus', index: 2 },
        ],
        gradient: ['#00ff00', '#ff0000'],
      },
    }),
  )
  t.after(fixture.cleanup)
  const { config } = loadConfig(fixture.file)
  assert.equal(config.wled.enabled, true)
  assert.equal(config.wled.protocol, 'ddp')
  assert.equal(config.wled.port, 4048)
  assert.equal(config.wled.leds, 120)
  assert.deepEqual(config.wled.sources, [
    { kind: 'channel', index: 4 },
    { kind: 'bus', index: 2 },
  ])
})
