import assert from 'node:assert/strict'
import test from 'node:test'
import { dbToLevel, formatDb, levelToDb } from '../packages/core/level.ts'

test('level 0 is silence', () => {
  assert.equal(levelToDb(0), -Infinity)
})

test('level curve hits the documented breakpoints', () => {
  assert.equal(levelToDb(0.0625), -60)
  assert.equal(levelToDb(0.25), -30)
  assert.equal(levelToDb(0.5), -10)
  assert.equal(levelToDb(0.75), 0)
  assert.equal(levelToDb(1), 10)
})

test('dB to level is the inverse of level to dB', () => {
  for (const db of [-89, -60, -45, -30, -20, -10, -6, 0, 6, 10]) {
    assert.ok(
      Math.abs(levelToDb(dbToLevel(db)) - db) < 1e-9,
      `round trip failed for ${db} dB`,
    )
  }
})

test('formatDb shows infinity, signs and one decimal', () => {
  assert.equal(formatDb(-Infinity), '-∞')
  assert.equal(formatDb(0), '0.0')
  assert.equal(formatDb(3.25), '+3.3')
  assert.equal(formatDb(-6), '-6.0')
})
