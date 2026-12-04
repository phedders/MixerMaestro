import assert from 'node:assert/strict'
import test from 'node:test'
import {
  accessFor,
  checkAccess,
  isAction,
  isLocalAddress,
} from '../apps/proxy/server/policy.ts'

test('queries without arguments are reads', () => {
  assert.equal(accessFor('/ch/01/mix/fader', []), 'read')
  assert.equal(accessFor('/bus/02/mix/on', []), 'read')
  assert.equal(accessFor('/config/routing/IN/1-8', []), 'read')
  assert.equal(accessFor('/fx/01/type', []), 'read')
  assert.equal(accessFor('/ch/01/config/name', []), 'read')
})

test('parameter leaves that look like action verbs are read queries', () => {
  assert.equal(accessFor('/fxrtn/01/grp/mute', []), 'read')
  assert.equal(accessFor('/auxin/01/grp/mute', []), 'read')
  assert.equal(accessFor('/ch/01/grp/mute', []), 'read')
  assert.equal(accessFor('/bus/01/grp/mute', []), 'read')
  assert.equal(accessFor('/config/mute', []), 'read')
  assert.equal(accessFor('/config/solo', []), 'read')
  assert.equal(isAction('/fxrtn/01/grp/mute', []), false)

  // The same paths with values are still writes.
  assert.equal(accessFor('/ch/01/grp/mute', [1]), 'mix')
  assert.equal(accessFor('/fxrtn/01/grp/mute', [1]), 'admin')
})

test('mixing writes are separated from console settings', () => {
  assert.equal(accessFor('/ch/01/mix/fader', [0.5]), 'mix')
  assert.equal(accessFor('/ch/01/mix/01/level', [0.5]), 'mix')
  assert.equal(accessFor('/bus/16/mix/on', [1]), 'mix')
  assert.equal(accessFor('/mtx/06/mix/pan', [-10]), 'mix')
  assert.equal(accessFor('/main/st/mix/fader', [0.7]), 'mix')
  assert.equal(accessFor('/dca/3/fader', [0.8]), 'mix')
  assert.equal(accessFor('/ch/01/grp/dca', [3]), 'mix')

  assert.equal(accessFor('/ch/01/config/name', ['Kick']), 'admin')
  assert.equal(accessFor('/ch/01/config/source', [4]), 'admin')
  assert.equal(accessFor('/preamp/01/gain', [0.5]), 'admin')
  assert.equal(accessFor('/fx/01/type', ['Hall']), 'admin')
  assert.equal(accessFor('/config/routing/IN/1-8', ['A1-8']), 'admin')
  assert.equal(accessFor('/outputs/main/01/src', [3]), 'admin')
})

test('argument-less actions are not mistaken for reads', () => {
  assert.equal(isAction('/scene/inc', []), true)
  assert.equal(isAction('/-snap/load', []), true)
  assert.equal(isAction('/-snap/store', []), true)
  assert.equal(isAction('/save', []), true)
  assert.equal(isAction('/panic', []), true)
  assert.equal(isAction('/ch/01/mix/fader', []), false)
  assert.equal(isAction('/config/routing/IN/1-8', []), false)

  assert.equal(accessFor('/scene/inc', []), 'admin')
  assert.equal(accessFor('/-snap/load', []), 'admin')
  assert.equal(accessFor('/panic', []), 'admin')
})

test('role checks follow viewer < operator < admin', () => {
  assert.deepEqual(checkAccess('viewer', '/ch/01/mix/fader', [0.5]), {
    allowed: false,
    access: 'mix',
  })
  assert.deepEqual(checkAccess('operator', '/ch/01/mix/fader', [0.5]), {
    allowed: true,
    access: 'mix',
  })
  assert.deepEqual(checkAccess('operator', '/ch/01/config/name', ['Kick']), {
    allowed: false,
    access: 'admin',
  })
  assert.deepEqual(checkAccess('admin', '/ch/01/config/name', ['Kick']), {
    allowed: true,
    access: 'admin',
  })

  for (const role of ['viewer', 'operator', 'admin'] as const) {
    assert.equal(
      checkAccess(role, '/ch/01/mix/fader', []).allowed,
      true,
      `${role} may read`,
    )
  }
})

test('reserved addresses are detected', () => {
  assert.equal(isLocalAddress('/mixer-maestro'), true)
  assert.equal(isLocalAddress('/mixer-maestro/login'), true)
  assert.equal(isLocalAddress('/xremote'), false)
  assert.equal(isLocalAddress('/ch/01/mix/fader'), false)
})
