import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import { Auth } from '../apps/proxy/server/auth.ts'
import {
  ASSERTION_AUDIENCE,
  ASSERTION_ISSUER,
  verifyAssertion,
} from '../apps/proxy/server/assertion.ts'

const SECRET = 'same-secret-as-service-maestro-123456'

function token(
  claims: Record<string, unknown>,
  secret = SECRET,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  const headerPart = encode(header)
  const payloadPart = encode(claims)
  const signature = createHmac('sha256', secret)
    .update(`${headerPart}.${payloadPart}`)
    .digest('base64url')
  return `${headerPart}.${payloadPart}.${signature}`
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000)
  return {
    iss: ASSERTION_ISSUER,
    aud: ASSERTION_AUDIENCE,
    sub: 'user-42',
    username: 'alice',
    iat: now,
    exp: now + 60,
    jti: 'assertion-1',
    mixerMaestro: {
      main: 'view',
      flows: 'view',
      mixer: 'control',
      proxy: 'none',
      surfaces: 'view',
    },
    ...overrides,
  }
}

test('verifies a Service Maestro assertion and maps grants', () => {
  const result = verifyAssertion(token(claims()), SECRET)
  assert.ok(result)
  assert.equal(result.user.name, 'alice')
  assert.equal(result.user.role, 'operator')
  assert.equal(result.user.permissions?.mixer, 'control')
  assert.equal(result.user.permissions?.proxy, 'none')
})

test('rejects expired, wrong-audience, wrong-issuer and tampered assertions', () => {
  const now = Math.floor(Date.now() / 1000)
  assert.equal(
    verifyAssertion(token(claims({ exp: now - 120 })), SECRET),
    null,
  )
  assert.equal(
    verifyAssertion(token(claims({ aud: 'some-other-app' })), SECRET),
    null,
  )
  assert.equal(
    verifyAssertion(token(claims({ iss: 'some-other-issuer' })), SECRET),
    null,
  )
  assert.equal(
    verifyAssertion(token(claims(), 'a-different-secret-that-is-long'), SECRET),
    null,
  )
  assert.equal(
    verifyAssertion(token(claims(), SECRET, { alg: 'none' }), SECRET),
    null,
  )
})

test('requires at least one usable grant', () => {
  assert.equal(
    verifyAssertion(
      token(
        claims({
          mixerMaestro: {
            main: 'none',
            flows: 'none',
            mixer: 'none',
            proxy: 'none',
            surfaces: 'none',
          },
        }),
      ),
      SECRET,
    ),
    null,
  )
})

test('an assertion can be exchanged for a signed session with grants', () => {
  const auth = new Auth(
    [{ name: 'local', role: 'admin', token: 'local-admin-token' }],
    'session-secret-that-is-long-enough',
    12,
    SECRET,
  )
  const result = auth.assertionFromToken(token(claims()))
  assert.ok(result)
  const session = auth.issue(result.user, 60_000)
  const verified = auth.verify(session)
  assert.ok(verified)
  assert.equal(verified.name, 'alice')
  assert.deepEqual(verified.permissions, result.user.permissions)
})

test('assertion verification is disabled without a configured secret', () => {
  const auth = new Auth(
    [{ name: 'local', role: 'admin', token: 'local-admin-token' }],
    'session-secret-that-is-long-enough',
    12,
  )
  assert.equal(auth.assertionFromToken(token(claims())), null)
})
