import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { buildGraph, withoutSilentRoutes } from '../packages/core/graph.ts'
import { dbToLevel } from '../packages/core/level.ts'
import { isZip, parseScene, scenesInZip } from '../packages/core/x32/scene.ts'

const fixture = readFileSync(new URL('./fixtures/test.scn', import.meta.url), 'utf8')

test('scene header and console metadata are read', () => {
  const { snapshot, sceneName, version } = parseScene(fixture, 'test.scn')

  assert.equal(sceneName, 'Test Show')
  assert.equal(version, '4.0')
  assert.equal(snapshot.source, 'file')
  assert.equal(snapshot.console.name, 'Test Show')
  assert.equal(snapshot.console.monoMode, 'LR+M')
  assert.equal(snapshot.console.routingMode, 'REC')
})

test('channel config, mix and sends are parsed from dB', () => {
  const { snapshot } = parseScene(fixture)
  const kick = snapshot.channels[0]

  assert.equal(kick.name, 'Kick')
  assert.equal(kick.sourceIndex, 1)
  assert.equal(kick.fader, dbToLevel(2.1))
  assert.equal(kick.on, true)
  assert.equal(kick.mainSt, true)
  assert.equal(kick.mainMono, false)
  assert.equal(kick.insert.on, true)
  assert.equal(kick.insert.slot, 1)
  assert.equal(kick.dcaMask, 1)
  assert.equal(kick.sourceBank, 'local')
  assert.equal(kick.sourceNumber, 1)
  assert.equal(kick.sourceKey, 'local:1')

  const send = kick.sends.find((item) => item.target === 1)
  assert.equal(send?.on, true)
  assert.equal(send?.level, dbToLevel(-6))

  const silent = kick.sends.find((item) => item.target === 2)
  assert.equal(silent?.on, true)
  assert.equal(silent?.level, 0)

  const vox = snapshot.channels[1]
  assert.equal(vox.mainMono, true)
  assert.equal(vox.mainLevel, dbToLevel(-5))
  assert.equal(vox.dcaMask, 0b100)
})

test('empty scene names fall back to a readable label', () => {
  const { snapshot } = parseScene(fixture)

  assert.equal(snapshot.mains[0].name, 'Main L/R')
  assert.equal(snapshot.channels[2].name, 'Ch 03')
  assert.equal(snapshot.channels[2].sourceIndex, 3)
  assert.equal(snapshot.channels[2].color, '#aab4b8')
})

test('input routing resolves AES50 A/B sources', () => {
  const routed = fixture
    .replace(
      '/config/routing/IN AN1-8 AN9-16 AN17-24 AN25-32 AUX1-4',
      '/config/routing/IN A1-8 A9-16 A17-24 B1-8 AUX1-4',
    )
    .replace('/ch/02/config "Vox" 1 BL 7', '/ch/02/config "Vox" 1 BL 33')
  const { snapshot } = parseScene(routed)

  const first = snapshot.channels[0]
  assert.equal(first.sourceBank, 'aes50a')
  assert.equal(first.sourceNumber, 1)
  assert.equal(first.sourceKey, 'aes50a:1')
  assert.equal(first.sourceLabel, 'AES50 A 1')

  const ninth = snapshot.channels[8]
  assert.equal(ninth.sourceBank, 'aes50a')
  assert.equal(ninth.sourceNumber, 9)

  const twentyFifth = snapshot.channels[24]
  assert.equal(twentyFifth.sourceBank, 'aes50b')
  assert.equal(twentyFifth.sourceNumber, 1)
  assert.equal(twentyFifth.sourceLabel, 'AES50 B 1')

  const aux = snapshot.channels[1]
  assert.equal(aux.sourceIndex, 33)
  assert.equal(aux.sourceBank, 'aux')
  assert.equal(aux.sourceLabel, 'Aux 1')
})

test('user input blocks resolve through the user routing table', () => {
  const userRoutes = Array.from({ length: 32 }, (_, index) => 33 + index).join(
    ' ',
  )
  const routed = fixture
    .replace(
      '/config/routing/IN AN1-8 AN9-16 AN17-24 AN25-32 AUX1-4',
      '/config/routing/IN UIN1-8 UIN9-16 UIN17-24 UIN25-32 UIN1-4',
    )
    .replace(
      '/config/routing REC',
      `/config/userrout/in ${userRoutes}\n/config/routing REC`,
    )
    .replace('/ch/02/config "Vox" 1 BL 7', '/ch/02/config "Vox" 1 BL 33')
  const { snapshot } = parseScene(routed)

  const first = snapshot.channels[0]
  assert.equal(first.sourceBank, 'aes50a')
  assert.equal(first.sourceNumber, 1)
  assert.equal(first.sourceKey, 'aes50a:1')
  assert.equal(first.sourceLabel, 'AES50 A 1')

  const ninth = snapshot.channels[8]
  assert.equal(ninth.sourceBank, 'aes50a')
  assert.equal(ninth.sourceNumber, 9)
  assert.equal(ninth.sourceLabel, 'AES50 A 9')

  const twentyFifth = snapshot.channels[24]
  assert.equal(twentyFifth.sourceBank, 'aes50a')
  assert.equal(twentyFifth.sourceNumber, 25)
  assert.equal(twentyFifth.sourceLabel, 'AES50 A 25')

  const aux = snapshot.channels[1]
  assert.equal(aux.sourceIndex, 33)
  assert.equal(aux.sourceBank, 'aes50a')
  assert.equal(aux.sourceNumber, 1)
  assert.equal(aux.sourceLabel, 'AES50 A 1')
})

test('user input blocks fall back to User In labels without a routing table', () => {
  const routed = fixture.replace(
    '/config/routing/IN AN1-8 AN9-16 AN17-24 AN25-32 AUX1-4',
    '/config/routing/IN UIN1-8 UIN9-16 UIN17-24 UIN25-32 UIN1-4',
  )
  const { snapshot } = parseScene(routed)
  const first = snapshot.channels[0]

  assert.equal(first.sourceBank, 'user')
  assert.equal(first.sourceNumber, 1)
  assert.equal(first.sourceKey, 'user:1')
  assert.equal(first.sourceLabel, 'User In 1')
})

test('buses, mains, matrices, DCAs and outputs are parsed', () => {
  const { snapshot } = parseScene(fixture)
  const bus = snapshot.buses[0]

  assert.equal(bus.name, 'Drums')
  assert.equal(bus.mainSt, true)
  assert.equal(bus.fader, dbToLevel(-2))
  assert.equal(bus.matrixSends[0].level, dbToLevel(-6))
  assert.equal(bus.dcaMask, 0b10)

  assert.equal(snapshot.mains[0].fader, 0)
  assert.equal(snapshot.mains[0].matrixSends[0].level, dbToLevel(-10))
  assert.equal(snapshot.mains[1].fader, dbToLevel(-16.8))

  assert.equal(snapshot.matrices[0].name, 'Delay')
  assert.equal(snapshot.matrices[0].fader, dbToLevel(-10))

  assert.equal(snapshot.outputs[0].sourceIndex, 4)
  assert.equal(snapshot.outputs[0].sourceLabel, 'MixBus 01')
  assert.equal(snapshot.outputs[1].sourceIndex, 20)

  const dca = snapshot.dcas[0]
  assert.equal(dca.name, 'Vocals')
  assert.equal(dca.fader, dbToLevel(-8.3))

  assert.equal(snapshot.fx[0].type, 'VREV')
})

test('scene pan values are read', () => {
  const panned = fixture.replace(
    '/ch/01/mix ON +2.1 ON +0 OFF -oo',
    '/ch/01/mix ON +2.1 ON -100 OFF -oo',
  )
  const { snapshot } = parseScene(panned)
  assert.equal(snapshot.channels[0].pan, -100)
})

test('scene import builds a graph and marks silent routes', () => {
  const { snapshot } = parseScene(fixture)
  const graph = buildGraph(snapshot)

  assert.equal(graph.source, 'file')
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.from === 'ch:1' &&
        edge.to === 'bus:1' &&
        Math.abs(edge.db - -6) < 1e-6,
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'fx:1' && edge.kind === 'insert',
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.from === 'bus:1' &&
        edge.to === 'main:st' &&
        Math.abs(edge.db - -2) < 1e-6,
    ),
  )
  assert.ok(
    graph.edges.some((edge) => edge.from === 'bus:1' && edge.to === 'mtx:1'),
  )
  assert.ok(
    graph.edges.some((edge) => edge.from === 'bus:1' && edge.to === 'out:1'),
  )
  const silent = graph.edges.find(
    (edge) => edge.from === 'ch:1' && edge.to === 'bus:2',
  )
  assert.ok(silent)
  assert.equal(silent.db, null)

  const visible = withoutSilentRoutes(graph)
  assert.ok(
    !visible.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:2'),
  )

  assert.equal(
    graph.dcas.reduce((total, dca) => total + dca.members.length, 0),
    3,
  )
})

test('zip backups list every scene and ignore extras', () => {
  const archive = zipSync({
    'show/Scene A.scn': strToU8(fixture),
    'show/Scene B.scn': strToU8(fixture.replace('Test Show', 'Second Show')),
    'show/readme.txt': strToU8('not a scene'),
    '__MACOSX/show/._Scene A.scn': strToU8('junk'),
  })

  assert.equal(isZip(archive), true)
  assert.equal(isZip(strToU8('#2.0#')), false)

  const scenes = scenesInZip(archive)
  assert.deepEqual(
    scenes.map((scene) => scene.path),
    ['show/Scene A.scn', 'show/Scene B.scn'],
  )
  assert.match(scenes[1].text, /Second Show/)
})
