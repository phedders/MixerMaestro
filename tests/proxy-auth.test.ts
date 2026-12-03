import assert from 'node:assert/strict'
import test from 'node:test'
import { Auth, SESSION_COOKIE } from '../apps/proxy/server/auth.ts'

const USERS = [
  { name: 'admin', role: 'admin' as const, token: 'admin-token-123' },
  { name: 'foh', role: 'operator' as const, token: 'foh-token-456' },
  { name: 'wall', role: 'viewer' as const, token: 'wall-token-789' },
]

function auth(ttlHours = 12) {
  return new Auth(USERS, 'test-secret-that-is-long-enough', ttlHours)
}

test('exchanges a user token for a signed session', () => {
  const instance = auth()
  const result = instance.login('foh-token-456', '10.0.0.5')
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.deepEqual(result.user, { name: 'foh', role: 'operator' })
  const session = instance.issue(result.user)
  assert.deepEqual(instance.verify(session), { name: 'foh', role: 'operator' })
})

test('rejects bad tokens and tampered sessions', () => {
  const instance = auth()
  assert.deepEqual(instance.login('', '10.0.0.5'), {
    ok: false,
    error: 'invalid',
  })
  assert.deepEqual(instance.login('nope', '10.0.0.5'), {
    ok: false,
    error: 'invalid',
  })

  const ok = instance.login('wall-token-789', '10.0.0.5')
  assert.equal(ok.ok, true)
  if (!ok.ok) return

  const session = instance.issue(ok.user)
  const [body, signature] = session.split('.')
  const flip = (value: string): string => {
    const index = Math.floor(value.length / 2)
    return `${value.slice(0, index)}${value[index] === 'A' ? 'B' : 'A'}${value.slice(index + 1)}`
  }
  assert.equal(instance.verify(`${flip(body)}.${signature}`), null)
  assert.equal(instance.verify(`${body}.${flip(signature)}`), null)
})

test('sessions expire', async () => {
  const instance = auth(0.5 / 3600) // half a second
  const result = instance.login('wall-token-789', '10.0.0.5')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const session = instance.issue(result.user)
  assert.notEqual(instance.verify(session), null)
  await new Promise((resolve) => setTimeout(resolve, 900))
  assert.equal(instance.verify(session), null)
})

test('rate limits repeated failures per address', () => {
  const instance = auth()
  for (let attempt = 0; attempt < 8; attempt += 1) {
    assert.equal(instance.login('wrong', '10.0.0.9').ok, false)
  }
  const limited = instance.login('admin-token-123', '10.0.0.9')
  assert.deepEqual(limited, { ok: false, error: 'rate' })

  // A different address is unaffected.
  assert.equal(instance.login('admin-token-123', '10.0.0.10').ok, true)
})

test('cookie attributes are safe defaults', () => {
  const instance = auth()
  const cookie = instance.cookieFor('abc.def', false, 60)
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=abc\\.def;`))
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /SameSite=Lax/)
  assert.match(cookie, /Max-Age=60/)
  assert.doesNotMatch(cookie, /Secure/)

  assert.match(instance.cookieFor('abc.def', true), /Secure/)
})
