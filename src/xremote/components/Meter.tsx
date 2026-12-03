import { meterColor, meterHeat } from '../params.ts'

interface MeterProps {
  level: number
  muted?: boolean
  tall?: boolean
}

export function Meter({ level, muted = false, tall = false }: MeterProps) {
  const heat = muted ? 0 : meterHeat(level)
  const color = meterColor(level)

  return (
    <div
      className={`meter${tall ? ' meter-tall' : ''}${muted ? ' meter-muted' : ''}`}
      title={heat > 0 ? `${(heat * 54 - 54).toFixed(1)} dBFS` : 'silent'}
      aria-hidden="true"
    >
      <span
        className="meter-fill"
        style={{ height: `${heat * 100}%`, background: color }}
      />
      <span className="meter-peak" style={{ bottom: `${heat * 100}%` }} />
    </div>
  )
}
