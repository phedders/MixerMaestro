import { useEffect, useState } from 'react'
import {
  ROLE_LABEL,
  ROLES,
  type ClientInfo,
  type PolicyInfo,
  type Role,
  type XRemoteStatus,
} from '../../../../packages/core/xremote.ts'
import { api } from '../api.ts'
import { timeAgo } from '../params.ts'

interface AccessViewProps {
  clients: ClientInfo[]
  policy: PolicyInfo | null
  status: XRemoteStatus | null
  notify(message: string, kind?: 'error' | 'warn' | 'info'): void
}

interface ScanConsole {
  host: string
  name: string
  model: string
  firmware: string
}

export function AccessView({
  clients,
  policy,
  status,
  notify,
}: AccessViewProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [host, setHost] = useState('192.168.1.100')
  const [port, setPort] = useState('10023')
  const [scan, setScan] = useState<ScanConsole[] | null>(null)
  const [scanning, setScanning] = useState(false)

  useEffect(() => {
    if (status?.host) setHost(status.host)
    if (status?.port) setPort(String(status.port))
  }, [status?.host, status?.port])

  const setRole = async (client: ClientInfo, value: string) => {
    setBusy(client.id)
    try {
      await api.setClientRole({
        id: client.id,
        role: value === 'auto' ? null : (value as Role),
      })
      notify(
        value === 'auto'
          ? `${client.id} follows the ACL again`
          : `${client.id} pinned to ${value}`,
        'info',
      )
    } catch (problem) {
      notify(
        problem instanceof Error ? problem.message : 'Could not change role',
      )
    } finally {
      setBusy(null)
    }
  }

  const forget = async (client: ClientInfo) => {
    setBusy(client.id)
    try {
      await api.forgetClient(client.id)
      notify(`${client.id} will reappear on its next packet`, 'info')
    } catch (problem) {
      notify(
        problem instanceof Error ? problem.message : 'Could not forget client',
      )
    } finally {
      setBusy(null)
    }
  }

  const connect = async (mode: 'live' | 'demo') => {
    setBusy(mode)
    try {
      const result = await api.reconnect(
        mode === 'demo'
          ? { mode: 'demo' }
          : { mode: 'live', host, port: Number(port) },
      )
      notify(result.status.message, 'info')
    } catch (problem) {
      notify(
        problem instanceof Error ? problem.message : 'Could not reconnect',
      )
    } finally {
      setBusy(null)
    }
  }

  const runScan = async () => {
    setScanning(true)
    setScan(null)
    try {
      const result = await api.scan()
      setScan(result.consoles)
      if (result.consoles.length === 0) {
        notify('No consoles answered /xinfo', 'warn')
      }
    } catch (problem) {
      notify(problem instanceof Error ? problem.message : 'Scan failed')
    } finally {
      setScanning(false)
    }
  }

  const overrides = new Set((policy?.overrides ?? []).map((entry) => entry.id))

  return (
    <div className="access-view">
      <div className="section-head">
        <div>
          <h2>Clients &amp; access</h2>
          <p>
            One console connection, shared with every downstream Xremote client.
            Pin a UDP endpoint here or put lasting rules in{' '}
            <code>mixer-maestro.config.json</code>.
          </p>
        </div>
        <span className="hint">
          {status?.webClients ?? 0} web session
          {(status?.webClients ?? 0) === 1 ? '' : 's'}
        </span>
      </div>

      <section className="panel panel-wide">
        <div className="panel-head">
          <h3>UDP clients</h3>
          <span>{clients.length} connected</span>
        </div>
        {clients.length === 0 ? (
          <p className="empty-state">
            No Xremote clients yet. Point X32-Edit, Mixing Station or another
            controller at this host on UDP {status?.port ?? 10023}.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Endpoint</th>
                  <th>Label</th>
                  <th>Role</th>
                  <th>Xremote</th>
                  <th>Meters</th>
                  <th>Packets</th>
                  <th>Writes</th>
                  <th>Blocked</th>
                  <th>Last seen</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {clients.map((client) => {
                  const pinned = overrides.has(client.id)
                  return (
                    <tr key={client.id}>
                      <td className="mono">{client.id}</td>
                      <td>{client.label}</td>
                      <td>
                        <select
                          value={pinned ? client.role : 'auto'}
                          disabled={busy === client.id}
                          onChange={(event) =>
                            void setRole(client, event.target.value)
                          }
                        >
                          <option value="auto">Automatic ({client.role})</option>
                          {ROLES.map((role) => (
                            <option key={role} value={role}>
                              {ROLE_LABEL[role]}
                            </option>
                          ))}
                        </select>
                        {pinned ? <span className="pin">pinned</span> : null}
                      </td>
                      <td>
                        <span className={`state-dot ${client.subscribed ? 'on' : ''}`} />
                        {client.subscribed ? 'on' : 'off'}
                      </td>
                      <td className="mono">{client.meters.join(' ') || '—'}</td>
                      <td className="mono">{client.packets}</td>
                      <td className="mono">{client.writes}</td>
                      <td className="mono">{client.blocked}</td>
                      <td>{timeAgo(client.lastSeen)}</td>
                      <td>
                        <button
                          type="button"
                          className="ghost danger"
                          disabled={busy === client.id}
                          onClick={() => void forget(client)}
                        >
                          Forget
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          Role overrides are in memory; they survive a client reconnect but not
          a proxy restart. Use the ACL below for permanent policy.
        </p>
      </section>

      <div className="panel-grid">
        <section className="panel">
          <div className="panel-head">
            <h3>Desk connection</h3>
            <span>
              {status?.state ?? 'offline'} · {status?.mode ?? 'live'}
            </span>
          </div>
          <div className="route-list">
            <div className="route-row">
              <label htmlFor="desk-host">Host</label>
              <input
                id="desk-host"
                value={host}
                disabled={busy !== null}
                onChange={(event) => setHost(event.target.value)}
                placeholder="192.168.1.100"
              />
            </div>
            <div className="route-row">
              <label htmlFor="desk-port">Port</label>
              <input
                id="desk-port"
                value={port}
                disabled={busy !== null}
                onChange={(event) => setPort(event.target.value)}
                inputMode="numeric"
              />
            </div>
          </div>
          <div className="button-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="primary"
              disabled={busy !== null}
              onClick={() => void connect('live')}
            >
              {busy === 'live' ? 'Connecting…' : 'Connect desk'}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={busy !== null}
              onClick={() => void connect('demo')}
            >
              {busy === 'demo' ? 'Starting…' : 'Use demo desk'}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={scanning}
              onClick={() => void runScan()}
            >
              {scanning ? 'Scanning…' : 'Scan network'}
            </button>
          </div>
          {scan ? (
            <div className="scan-results">
              {scan.length === 0 ? (
                <p className="hint">No replies.</p>
              ) : (
                scan.map((console) => (
                  <button
                    type="button"
                    key={`${console.host}-${console.name}`}
                    className="scan-result"
                    onClick={() => setHost(console.host)}
                    title="Use this address"
                  >
                    <strong>{console.name}</strong>
                    <span>
                      {console.model} · {console.firmware} · {console.host}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Policy</h3>
            <span>From the config file</span>
          </div>
          <p className="hint" style={{ marginBottom: 10 }}>
            Default role: <strong>{policy?.defaultRole ?? 'viewer'}</strong>
          </p>
          <div className="policy-list">
            {(policy?.acl ?? []).length === 0 ? (
              <p className="empty-state">No ACL rules; only the default applies.</p>
            ) : (
              policy?.acl.map((rule) => (
                <div className="policy-row" key={rule.cidr}>
                  <code>{rule.cidr}</code>
                  <span className={`role-badge role-${rule.role}`}>
                    {ROLE_LABEL[rule.role]}
                  </span>
                  <span>{rule.label ?? ''}</span>
                </div>
              ))
            )}
          </div>
          <p className="eyebrow" style={{ marginTop: 14 }}>
            Web users
          </p>
          <div className="policy-list">
            {(policy?.users ?? []).map((user) => (
              <div className="policy-row" key={user.name}>
                <span>{user.name}</span>
                <span className={`role-badge role-${user.role}`}>
                  {ROLE_LABEL[user.role]}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
