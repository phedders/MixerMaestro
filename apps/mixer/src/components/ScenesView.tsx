import { useMemo, useState } from 'react'
import type { ParamArg, Role } from '../../../../packages/core/xremote.ts'
import { api } from '../api.ts'
import { OSC } from '../api.ts'
import { stringAt, type ParamMap } from '../params.ts'

interface ScenesViewProps {
  params: ParamMap
  role: Role
  ready: boolean
  send(address: string, args: ParamArg[], immediate?: boolean): void
}

interface Cue {
  index: number
  number: number
  name: string
}

export function ScenesView({ params, role, ready, send }: ScenesViewProps) {
  const [query, setQuery] = useState('')
  const [hideEmpty, setHideEmpty] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const canAdmin = role === 'admin' && ready

  const cues = useMemo<Cue[]>(() => {
    const out: Cue[] = []
    for (let index = 0; index < 100; index += 1) {
      const name = stringAt(
        params,
        `/-snap/${index.toString().padStart(3, '0')}/name`,
        '',
      )
      if (hideEmpty && !name.trim()) continue
      out.push({ index, number: index + 1, name: name.trim() })
    }
    return out
  }, [params, hideEmpty])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return cues
    return cues.filter(
      (cue) =>
        cue.name.toLowerCase().includes(needle) ||
        String(cue.number).includes(needle),
    )
  }, [cues, query])

  const recall = (cue: Cue) => {
    if (!canAdmin) return
    setMessage(`Recalling scene ${String(cue.number).padStart(3, '0')}…`)
    send('/-snap/load', [OSC.i(cue.index)], true)
    window.setTimeout(() => setMessage(null), 2500)
  }

  const refreshNames = async () => {
    setBusy('refresh')
    setMessage(null)
    try {
      const result = await api.refresh()
      setMessage(result.message)
    } catch (problem) {
      setMessage(problem instanceof Error ? problem.message : 'Refresh failed')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="scenes-view">
      <div className="section-head">
        <div>
          <h2>Scenes</h2>
          <p>
            Cue list read from <code>/-snap/NNN/name</code>. Recall writes the
            scene number to the desk; every role can watch, admins can recall.
          </p>
        </div>
        <div className="button-row">
          <label className="check">
            <input
              type="checkbox"
              checked={hideEmpty}
              onChange={(event) => setHideEmpty(event.target.checked)}
            />
            Hide empty
          </label>
          <button
            type="button"
            className="ghost"
            disabled={busy !== null || role !== 'admin'}
            onClick={() => void refreshNames()}
          >
            {busy === 'refresh' ? 'Refreshing…' : 'Refresh list'}
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="scene-toolbar">
          <input
            type="search"
            placeholder="Search cues…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className="hint">
            {filtered.length} of {cues.length} cues
          </span>
        </div>

        {message ? <p className="inline-message">{message}</p> : null}

        <div className="scene-list">
          {filtered.length === 0 ? (
            <p className="empty-state">No scenes match that search.</p>
          ) : null}
          {filtered.map((cue) => (
            <div className="scene-row" key={cue.index}>
              <span className="scene-number">
                {String(cue.number).padStart(3, '0')}
              </span>
              <span className={`scene-name${cue.name ? '' : ' is-empty'}`}>
                {cue.name || 'Empty'}
              </span>
              <button
                type="button"
                className="ghost"
                disabled={!canAdmin}
                title={
                  canAdmin
                    ? `Recall scene ${cue.number}`
                    : 'Admin access is required to recall scenes'
                }
                onClick={() => recall(cue)}
              >
                Recall
              </button>
            </div>
          ))}
        </div>
      </div>

      <StoreScene
        canAdmin={canAdmin}
        onDone={setMessage}
      />
    </div>
  )
}

function StoreScene({
  canAdmin,
  onDone,
}: {
  canAdmin: boolean
  onDone(message: string | null): void
}) {
  const [number, setNumber] = useState('1')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const store = async () => {
    const scene = Number(number)
    if (!Number.isInteger(scene) || scene < 1 || scene > 100) {
      onDone('Scene number must be 1–100')
      return
    }
    if (!name.trim()) {
      onDone('Give the scene a name')
      return
    }
    setBusy(true)
    try {
      await api.osc({
        address: '/-snap/store',
        args: [OSC.i(scene - 1)],
      })
      await new Promise((resolve) => setTimeout(resolve, 120))
      await api.osc({
        address: `/-snap/${(scene - 1).toString().padStart(3, '0')}/name`,
        args: [OSC.s(name.trim())],
      })
      onDone(`Stored scene ${String(scene).padStart(3, '0')} as ${name.trim()}`)
      setName('')
    } catch (problem) {
      onDone(problem instanceof Error ? problem.message : 'Could not store scene')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel panel-compact">
      <div className="panel-head">
        <h3>Store current state</h3>
        <span>Admin only</span>
      </div>
      <div className="store-row">
        <label>
          Scene
          <input
            type="number"
            min={1}
            max={100}
            value={number}
            disabled={!canAdmin || busy}
            onChange={(event) => setNumber(event.target.value)}
          />
        </label>
        <label className="grow">
          Name
          <input
            value={name}
            maxLength={16}
            disabled={!canAdmin || busy}
            placeholder="e.g. Set 2"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="primary"
          disabled={!canAdmin || busy}
          onClick={() => void store()}
        >
          {busy ? 'Storing…' : 'Store'}
        </button>
      </div>
      <p className="hint">
        Store overwrites the selected scene on the desk. Use the OSC console if
        you need to save shows or snippets instead.
      </p>
    </section>
  )
}
