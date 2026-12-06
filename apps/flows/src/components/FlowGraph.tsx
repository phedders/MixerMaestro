import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { PointerEvent as ReactPointerEvent, Ref } from 'react'
import type { FlowEdge, FlowGraph, FlowNode } from '../../../../packages/core/types.ts'
import { formatDb } from '../../../../packages/core/level.ts'
import { linkedNodeIds } from '../lib/filters.ts'
import { useMeterFrame } from '../lib/meterStore.ts'
import {
  EDGE_KINDS,
  SECTION_COLORS,
  SECTION_LABELS,
  layoutGraph,
} from '../lib/layout.ts'

const FONT = 'Inter, system-ui, -apple-system, Segoe UI, sans-serif'
const MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace'

const EDGE_COLORS: Record<FlowEdge['kind'], string> = {
  source: '#4a5a62',
  send: '#6fb04a',
  main: '#d8a23a',
  matrix: '#9a74e0',
  insert: '#d05a8a',
  output: '#5f6f77',
}

interface Transform {
  x: number
  y: number
  k: number
}

export interface FlowGraphHandle {
  exportSvg: () => void
  fit: () => void
}

interface FlowGraphProps {
  graph: FlowGraph
  nodes: FlowNode[]
  edges: FlowEdge[]
  selectedId: string | null
  /** Only set after the user picks a node, so the initial view stays undimmed. */
  highlightId: string | null
  onSelect: (id: string) => void
  onClearSelection: () => void
  onFocus: (id: string) => void
  showValues: boolean
  showMeters: boolean
  dcaLayer: boolean
  activeDca: number | null
  /** Horizontal separation between signal-flow columns. */
  spread: number
  emptyHint?: string
}

function levelHeat(level: number): number {
  if (!Number.isFinite(level) || level <= 0.0001) return 0
  const db = 20 * Math.log10(level)
  return Math.max(0, Math.min(1, (db + 54) / 54))
}

function meterColor(level: number): string {
  const heat = levelHeat(level)
  if (heat >= 0.82) return '#f06c9b'
  if (heat >= 0.58) return '#f2b544'
  return '#6fd44a'
}

function truncate(text: string, maxWidth: number, charWidth: number): string {
  const max = Math.max(4, Math.floor(maxWidth / charWidth))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export const FlowGraphView = forwardRef(function FlowGraphView(
  {
    graph,
    nodes,
    edges,
    selectedId,
    highlightId,
    onSelect,
    onClearSelection,
    onFocus,
    showValues,
    showMeters,
    dcaLayer,
    activeDca,
    spread,
    emptyHint,
  }: FlowGraphProps,
  ref: Ref<FlowGraphHandle>,
) {
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [size, setSize] = useState({ width: 900, height: 620 })
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 })
  const panRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
    target: EventTarget | null
  } | null>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{
    distance: number
    centerX: number
    centerY: number
    k: number
    x: number
    y: number
  } | null>(null)
  /** Suppresses the synthetic click that follows a two-finger gesture. */
  const pinchedRef = useRef(false)

  const layout = useMemo(
    () => layoutGraph(nodes, edges, { spread }),
    [nodes, edges, spread],
  )

  const stereoGroups = useMemo(() => {
    const groups = new Map<string, typeof layout.nodes>()
    for (const node of layout.nodes) {
      if (!node.stereoPair) continue
      const key = `${node.stereoPair}@${Math.round(node.x)}`
      groups.set(key, [...(groups.get(key) ?? []), node])
    }

    const padding = 7
    return [...groups.entries()]
      .filter(([, members]) => members.length > 1)
      .map(([key, members]) => {
        const ordered = [...members].sort((a, b) => a.y - b.y)
        const minX = Math.min(
          ...ordered.map((node) => node.x - node.width / 2),
        )
        const maxX = Math.max(
          ...ordered.map((node) => node.x + node.width / 2),
        )
        const minY = Math.min(
          ...ordered.map((node) => node.y - node.height / 2),
        )
        const maxY = Math.max(
          ...ordered.map((node) => node.y + node.height / 2),
        )
        return {
          key,
          pair: ordered[0].stereoPair,
          members: ordered,
          x: minX - padding,
          y: minY - padding,
          width: maxX - minX + padding * 2,
          height: maxY - minY + padding * 2,
          color: SECTION_COLORS[ordered[0].section],
        }
      })
  }, [layout])

  const meterFrame = useMeterFrame(showMeters)

  const meterLevels = useMemo(() => {
    if (!showMeters || !meterFrame) return null

    const levels = new Map<string, number>()
    meterFrame.channels.forEach((value, index) =>
      levels.set(`ch:${index + 1}`, value),
    )
    const auxLevels = meterFrame.aux ?? []
    auxLevels.forEach((value, index) =>
      levels.set(`auxin:${index + 1}`, value),
    )
    meterFrame.buses.forEach((value, index) =>
      levels.set(`bus:${index + 1}`, value),
    )
    meterFrame.matrices.forEach((value, index) =>
      levels.set(`mtx:${index + 1}`, value),
    )
    levels.set('main:st', meterFrame.mainSt)
    levels.set('main:m', meterFrame.mainM)
    levels.set('main:l', meterFrame.mainL)
    levels.set('main:r', meterFrame.mainR)
    levels.set('main:c', meterFrame.mainM)
    meterFrame.outputs.forEach((value, index) =>
      levels.set(`out:${index + 1}`, value),
    )
    meterFrame.fx.forEach((value, index) =>
      levels.set(`fx:${index + 1}`, value),
    )

    // Inputs have no own meter; show the hottest channel they feed.
    for (const edge of edges) {
      if (edge.kind !== 'source') continue
      const channelLevel = levels.get(edge.to) ?? 0
      const inputLevel = levels.get(edge.from) ?? 0
      if (channelLevel > inputLevel) levels.set(edge.from, channelLevel)
    }

    return levels
  }, [showMeters, meterFrame, edges])

  const dcaById = useMemo(
    () => new Map(graph.dcas.map((dca) => [dca.id, dca])),
    [graph.dcas],
  )

  const memberOfActive = useMemo(() => {
    if (!activeDca) return null
    return new Set(dcaById.get(activeDca)?.members ?? [])
  }, [activeDca, dcaById])

  const activeHighlightId =
    highlightId && nodes.some((node) => node.id === highlightId)
      ? highlightId
      : null

  const linked = useMemo(
    () =>
      activeHighlightId
        ? linkedNodeIds(edges, activeHighlightId, nodes)
        : null,
    [activeHighlightId, edges, nodes],
  )

  useEffect(() => {
    const element = wrapperRef.current
    if (!element) return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize({ width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const fit = useCallback(() => {
    const padding = 32
    const scale = Math.min(
      (size.width - padding * 2) / layout.width,
      (size.height - padding * 2) / layout.height,
      1.2,
    )
    const k = Math.max(0.12, scale)
    setTransform({
      x: (size.width - layout.width * k) / 2 - layout.minX * k,
      y: (size.height - layout.height * k) / 2 - layout.minY * k,
      k,
    })
  }, [layout, size])

  useEffect(() => {
    fit()
  }, [fit])

  const zoomBy = useCallback(
    (factor: number) => {
      setTransform((current) => {
        const k = Math.min(3, Math.max(0.12, current.k * factor))
        const ratio = k / current.k
        const cx = size.width / 2
        const cy = size.height / 2
        return {
          k,
          x: cx - (cx - current.x) * ratio,
          y: cy - (cy - current.y) * ratio,
        }
      })
    },
    [size],
  )

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = svg.getBoundingClientRect()
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      setTransform((current) => {
        const k = Math.min(
          3,
          Math.max(0.12, current.k * Math.exp(-event.deltaY * 0.0015)),
        )
        const ratio = k / current.k
        return {
          k,
          x: px - (px - current.x) * ratio,
          y: py - (py - current.y) * ratio,
        }
      })
    }

    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  const exportSvg = useCallback(() => {
    const svg = svgRef.current
    if (!svg) return

    const clone = svg.cloneNode(true) as SVGSVGElement
    const content = clone.querySelector('[data-graph-content]')
    content?.setAttribute('transform', '')

    const padding = 36
    const x = layout.minX - padding
    const y = layout.minY - padding
    const width = layout.width + padding * 2
    const height = layout.height + padding * 2

    clone.setAttribute('viewBox', `${x} ${y} ${width} ${height}`)
    clone.setAttribute('width', String(Math.round(width)))
    clone.setAttribute('height', String(Math.round(height)))
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')

    const xml = new XMLSerializer().serializeToString(clone)
    downloadBlob(
      new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${xml}`], {
        type: 'image/svg+xml',
      }),
      'mixer-maestro.svg',
    )
  }, [layout])

  useImperativeHandle(ref, () => ({ exportSvg, fit }), [exportSvg, fit])

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pointers = pointersRef.current
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (pointers.size === 1) pinchedRef.current = false

    if (pointers.size === 2) {
      const [first, second] = [...pointers.values()]
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        centerX: (first.x + second.x) / 2,
        centerY: (first.y + second.y) / 2,
        k: transform.k,
        x: transform.x,
        y: transform.y,
      }
      panRef.current = null
      pinchedRef.current = true
      for (const id of pointers.keys()) {
        try {
          event.currentTarget.setPointerCapture(id)
        } catch {
          // Synthetic pointer events and some touch devices have no capture.
        }
      }
      return
    }

    if (pointers.size > 2) return
    if ((event.target as Element).closest('[data-node-id]')) return

    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointer events and some touch devices have no capture.
    }
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: transform.x,
      originY: transform.y,
      moved: false,
      target: event.target,
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pointers = pointersRef.current
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (pointers.size >= 2) {
      const [first, second] = [...pointers.values()]
      const pinch = pinchRef.current
      if (!pinch) return

      const distance = Math.max(
        1,
        Math.hypot(second.x - first.x, second.y - first.y),
      )
      const centerX = (first.x + second.x) / 2
      const centerY = (first.y + second.y) / 2
      const k = Math.min(3, Math.max(0.12, pinch.k * (distance / pinch.distance)))
      const ratio = k / pinch.k

      setTransform({
        k,
        x: centerX - (pinch.centerX - pinch.x) * ratio,
        y: centerY - (pinch.centerY - pinch.y) * ratio,
      })
      return
    }

    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return

    const dx = event.clientX - pan.startX
    const dy = event.clientY - pan.startY
    if (!pan.moved && Math.hypot(dx, dy) > 4) pan.moved = true
    if (!pan.moved) return

    setTransform((current) => ({
      ...current,
      x: pan.originX + dx,
      y: pan.originY + dy,
    }))
  }

  const endPan = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pointers = pointersRef.current
    pointers.delete(event.pointerId)

    if (pointers.size < 2) pinchRef.current = null

    if (pointers.size === 1) {
      // Continue panning with the remaining finger after a pinch.
      const [pointerId, point] = [...pointers.entries()][0]
      panRef.current = {
        pointerId,
        startX: point.x,
        startY: point.y,
        originX: transform.x,
        originY: transform.y,
        moved: true,
        target: null,
      }
      return
    }

    if (pointers.size > 0) return

    const pan = panRef.current
    panRef.current = null
    if (pinchedRef.current || (pan && pan.moved)) return

    const target = pan?.target
    if (target instanceof Element) {
      if (target.closest('[data-node-id], [data-edge-id]')) return
    }
    onClearSelection()
  }

  const pad = 36
  const background = {
    x: layout.minX - pad,
    y: layout.minY - pad,
    width: layout.width + pad * 2,
    height: layout.height + pad * 2,
  }

  return (
    <div className="graph-wrap" ref={wrapperRef}>
      <svg
        ref={svgRef}
        className="flow-svg"
        viewBox={`0 0 ${size.width} ${size.height}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        role="img"
        aria-label="X32 signal flow diagram"
      >
        <defs>
          <filter
            id="stereo-glow"
            x="-40%"
            y="-40%"
            width="180%"
            height="180%"
          >
            <feGaussianBlur stdDeviation="3.4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {EDGE_KINDS.map((kind) => (
            <marker
              key={kind}
              id={`arrow-${kind}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={EDGE_COLORS[kind]} />
            </marker>
          ))}
        </defs>

        <g
          data-graph-content
          transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}
        >
          <rect
            x={background.x}
            y={background.y}
            width={background.width}
            height={background.height}
            rx={18}
            fill="#0c1012"
          />

          {stereoGroups.map((group) => {
            const memberIds = group.members.map((node) => node.id)
            const dimmed =
              (memberOfActive !== null &&
                !memberIds.some((id) => memberOfActive.has(id))) ||
              (linked !== null &&
                !memberIds.some((id) => linked.has(id)))
            const first = group.members[0]
            const last = group.members[group.members.length - 1]
            const connectorX = first.x
            const connectorTop = first.y + first.height / 2
            const connectorBottom = last.y - last.height / 2
            const connectorMid = (connectorTop + connectorBottom) / 2

            return (
              <g
                key={group.key}
                data-stereo-pair={group.pair}
                opacity={dimmed ? 0.12 : 1}
                style={{ pointerEvents: 'none' }}
              >
                <title>Stereo-linked pair</title>
                <rect
                  className="stereo-halo"
                  x={group.x}
                  y={group.y}
                  width={group.width}
                  height={group.height}
                  rx={15}
                  fill={group.color}
                  fillOpacity={0.045}
                  stroke={group.color}
                  strokeOpacity={0.42}
                  strokeWidth={1.2}
                  filter="url(#stereo-glow)"
                />
                {connectorBottom > connectorTop ? (
                  <>
                    <line
                      x1={connectorX}
                      y1={connectorTop}
                      x2={connectorX}
                      y2={connectorBottom}
                      stroke={group.color}
                      strokeOpacity={0.65}
                      strokeWidth={2}
                    />
                    <circle
                      cx={connectorX}
                      cy={connectorMid}
                      r={2.4}
                      fill={group.color}
                      fillOpacity={0.85}
                    />
                  </>
                ) : null}
              </g>
            )
          })}

          {edges.map((edge) => {
            const from = layout.byId.get(edge.from)
            const to = layout.byId.get(edge.to)
            if (!from || !to) return null

            const startX = from.x + from.width / 2
            const startY = from.y
            const endX = to.x - to.width / 2
            const endY = to.y
            const curve = Math.max(26, (endX - startX) * 0.45)
            const path = `M ${startX} ${startY} C ${startX + curve} ${startY}, ${endX - curve} ${endY}, ${endX} ${endY}`

            const linkedEdge =
              activeHighlightId !== null &&
              (edge.from === activeHighlightId || edge.to === activeHighlightId)
            const dimmed =
              (memberOfActive !== null &&
                !memberOfActive.has(edge.from) &&
                !memberOfActive.has(edge.to)) ||
              (linked !== null && !linkedEdge)

            const silent = edge.db === null
            const meterSource = meterLevels?.get(edge.from) ?? 0
            const meterTarget = meterLevels?.get(edge.to) ?? 0
            const meterLevel =
              edge.kind === 'insert' || edge.kind === 'output'
                ? meterTarget
                : meterSource
            const heat = meterLevels && !silent ? levelHeat(meterLevel) : 0
            const meterPaint =
              heat > 0.02 ? meterColor(meterLevel) : null
            const label =
              showValues && edge.kind !== 'source'
                ? edge.kind === 'insert'
                  ? 'insert'
                  : edge.kind === 'output'
                    ? 'route'
                    : `${formatDb(edge.db)} dB`
                : ''

            const midX = (startX + endX) / 2
            const midY = (startY + endY) / 2
            const labelWidth = label ? label.length * 5.5 + 10 : 0

            return (
              <g
                key={edge.id}
                data-edge-id={edge.id}
                opacity={
                  dimmed
                    ? 0.12
                    : silent
                      ? 0.45
                      : edge.kind === 'insert'
                        ? 0.85
                        : 0.95
                }
              >
                <path
                  d={path}
                  fill="none"
                  stroke={meterPaint ?? EDGE_COLORS[edge.kind]}
                  strokeWidth={
                    0.9 +
                    edge.level * 2.1 +
                    (linkedEdge ? 0.7 : 0) +
                    heat * 2.2
                  }
                  strokeDasharray={
                    edge.kind === 'insert' ? '6 4' : silent ? '2 3' : undefined
                  }
                  markerEnd={`url(#arrow-${edge.kind})`}
                />
                {label ? (
                  <g transform={`translate(${midX} ${midY})`}>
                    <rect
                      x={-labelWidth / 2}
                      y={-8}
                      width={labelWidth}
                      height={14}
                      rx={4}
                      fill="#0c1012"
                      stroke="#253036"
                    />
                    <text
                      x={0}
                      y={2}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fill="#9ca9ae"
                      fontFamily={MONO}
                      fontSize={8.5}
                    >
                      {label}
                    </text>
                  </g>
                ) : null}
              </g>
            )
          })}

          {layout.nodes.map((node) => {
            const color = SECTION_COLORS[node.section]
            const selected = node.id === selectedId
            const linkedNode = linked?.has(node.id) ?? false
            const dimmed =
              (memberOfActive !== null && !memberOfActive.has(node.id)) ||
              (linked !== null && !linkedNode)
            const muted = node.muted
            const dbText =
              showValues && node.db !== null ? `${formatDb(node.db)} dB` : ''
            const dcas = node.dcas
              .map((id) => dcaById.get(id))
              .filter((dca): dca is NonNullable<typeof dca> => Boolean(dca))

            return (
              <g
                key={node.id}
                data-node-id={node.id}
                transform={`translate(${node.x - node.width / 2} ${node.y - node.height / 2})`}
                opacity={dimmed ? 0.16 : 1}
                onClick={() => {
                  if (pinchedRef.current) return
                  onSelect(node.id)
                }}
                onDoubleClick={() => {
                  if (pinchedRef.current) return
                  onFocus(node.id)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSelect(node.id)
                  }
                }}
                role="button"
                tabIndex={0}
                aria-label={`${node.label}, ${SECTION_LABELS[node.section]}`}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  width={node.width}
                  height={node.height}
                  rx={9}
                  fill={selected ? '#1b2620' : '#151d21'}
                  stroke={selected ? '#9bdb4d' : color}
                  strokeOpacity={selected ? 1 : linkedNode ? 0.9 : 0.5}
                  strokeWidth={selected ? 2 : linkedNode ? 1.5 : 1}
                />
                <rect width={3} height={node.height} rx={1.5} fill={color} />

                {dcaLayer && dcas.length > 0
                  ? dcas.map((dca, index) => (
                      <circle
                        key={dca.id}
                        cx={14 + index * 9}
                        cy={9}
                        r={2.8}
                        fill={dca.color}
                        opacity={activeDca && dca.id !== activeDca ? 0.3 : 1}
                      />
                    ))
                  : null}

                <text
                  x={14}
                  y={24}
                  fill={muted ? '#7c8a90' : '#e4ecef'}
                  fontFamily={FONT}
                  fontSize={13.4}
                  fontWeight={600}
                >
                  {truncate(
                    node.label,
                    node.db === null ? node.width - 28 : node.width - 74,
                    7.1,
                  )}
                </text>

                <text
                  x={14}
                  y={37}
                  fill="#97a8af"
                  fontFamily={MONO}
                  fontSize={10.2}
                >
                  {truncate(node.sublabel, node.width - 28, 6)}
                </text>

                {dbText ? (
                  <text
                    x={node.width - 10}
                    y={24}
                    textAnchor="end"
                    fill={muted ? '#f06c9b' : color}
                    fontFamily={MONO}
                    fontSize={10}
                  >
                    {dbText}
                  </text>
                ) : null}

                {muted ? (
                  <text
                    x={node.width - 10}
                    y={40}
                    textAnchor="end"
                    fill="#f06c9b"
                    fontFamily={MONO}
                    fontSize={8}
                  >
                    MUTED
                  </text>
                ) : null}

                {showMeters && meterLevels
                  ? (() => {
                      const nodeLevel = meterLevels.get(node.id) ?? 0
                      const heat = levelHeat(nodeLevel)
                      if (heat <= 0.02) return null
                      return (
                        <rect
                          x={6}
                          y={node.height - 3}
                          width={(node.width - 12) * heat}
                          height={2}
                          rx={1}
                          fill={meterColor(nodeLevel)}
                          opacity={dimmed ? 0.2 : 1}
                        />
                      )
                    })()
                  : null}

                {node.badges.length > 0 ? (
                  <text
                    x={14}
                    y={node.height - 7}
                    fill="#d05a8a"
                    fontFamily={MONO}
                    fontSize={8}
                  >
                    {truncate(node.badges.join(' · '), node.width - 28, 5)}
                  </text>
                ) : null}

                <title>
                  {`${node.label}\n${node.sublabel}\n${SECTION_LABELS[node.section]}${
                    dbText ? `\n${dbText} dB` : ''
                  }`}
                </title>
              </g>
            )
          })}
        </g>
      </svg>

      <div className="graph-controls">
        <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out">
          −
        </button>
        <button type="button" onClick={fit} aria-label="Fit to view">
          Fit
        </button>
      </div>

      {layout.nodes.length === 0 ? (
        <div className="graph-empty">
          <span>{emptyHint ?? 'No flows match the current filters.'}</span>
        </div>
      ) : null}
    </div>
  )
})
