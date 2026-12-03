import { useState } from 'react'
import { ROLE_LABEL, ROLE_SUMMARY, ROLES } from '../../../../packages/core/xremote.ts'
import { ApiError } from '../api.ts'

interface LoginProps {
  onLogin(token: string): Promise<void>
}

export function Login({ onLogin }: LoginProps) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!token.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await onLogin(token.trim())
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 401) {
        setError('That token was not recognised.')
      } else if (problem instanceof ApiError && problem.status === 429) {
        setError('Too many attempts. Wait five minutes and try again.')
      } else {
        setError(
          problem instanceof Error ? problem.message : 'Could not sign in.',
        )
      }
      setBusy(false)
    }
  }

  return (
    <div className="login-page">
      <div className="login-glow" />
      <div className="login-card">
        <div className="brand brand-login">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div>
            <h1>Mixer Maestro</h1>
            <p>Proxy &amp; mixer control surface</p>
          </div>
        </div>

        <form onSubmit={submit} className="login-form">
          <label htmlFor="token">Access token</label>
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="current-password"
            autoFocus
            placeholder="Paste the token from mixer-maestro.config.json"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            spellCheck={false}
          />
          <button type="submit" className="primary" disabled={busy || !token.trim()}>
            {busy ? 'Checking…' : 'Open the desk'}
          </button>
          {error ? <p className="login-error">{error}</p> : null}
        </form>

        <div className="login-roles">
          <p className="eyebrow">Access levels</p>
          <ul>
            {ROLES.map((role) => (
              <li key={role}>
                <span className={`role-dot role-${role}`} />
                <div>
                  <strong>{ROLE_LABEL[role]}</strong>
                  <span>{ROLE_SUMMARY[role]}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="login-foot">
          The proxy connects to one desk; any number of Xremote clients can then
          share it. Tokens and IP rules live in{' '}
          <code>mixer-maestro.config.json</code>.
        </p>
      </div>
    </div>
  )
}
