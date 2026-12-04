import {
  auxBase,
  boolAt,
  busBase,
  busName,
  channelBase,
  dcaName,
  matrixName,
  numberAt,
  pad2,
  type ParamMap,
} from './params.ts'

export type SpillKind = 'dca' | 'bus' | 'matrix'

export interface SpillView {
  kind: SpillKind
  id: number
  tab: 'channels' | 'buses'
  title: string
  detail: string
  channelIds: Set<number>
  auxIds: Set<number>
  busIds: Set<number>
}

function idsWhere(
  count: number,
  predicate: (id: number) => boolean,
): Set<number> {
  const ids = new Set<number>()
  for (let id = 1; id <= count; id += 1) {
    if (predicate(id)) ids.add(id)
  }
  return ids
}

function routedTo(
  params: ParamMap,
  base: string,
  target: number,
): boolean {
  if (!boolAt(params, `${base}/mix/on`, true)) return false
  if (!boolAt(params, `${base}/mix/${pad2(target)}/on`, false)) return false
  return numberAt(params, `${base}/mix/${pad2(target)}/level`, 0) > 0.0001
}

export function resolveSpill(
  kind: SpillKind,
  id: number,
  params: ParamMap,
): SpillView {
  if (kind === 'dca') {
    const bit = 1 << Math.max(0, id - 1)
    const channelIds = idsWhere(
      32,
      (channel) =>
        (numberAt(params, `${channelBase(channel)}/grp/dca`, 0) & bit) !== 0,
    )
    return {
      kind,
      id,
      tab: 'channels',
      title: `DCA ${dcaName(params, id)}`,
      detail: `${channelIds.size} channel${channelIds.size === 1 ? '' : 's'}`,
      channelIds,
      auxIds: new Set(),
      busIds: new Set(),
    }
  }

  if (kind === 'bus') {
    const channelIds = idsWhere(32, (channel) =>
      routedTo(params, channelBase(channel), id),
    )
    const auxIds = idsWhere(8, (aux) => routedTo(params, auxBase(aux), id))
    const total = channelIds.size + auxIds.size
    return {
      kind,
      id,
      tab: 'channels',
      title: `Bus ${pad2(id)} · ${busName(params, id)}`,
      detail: `${total} source${total === 1 ? '' : 's'}`,
      channelIds,
      auxIds,
      busIds: new Set(),
    }
  }

  const busIds = idsWhere(16, (bus) => routedTo(params, busBase(bus), id))
  return {
    kind,
    id,
    tab: 'buses',
    title: `Matrix ${id} · ${matrixName(params, id)}`,
    detail: `${busIds.size} bus${busIds.size === 1 ? '' : 'es'}`,
    channelIds: new Set(),
    auxIds: new Set(),
    busIds,
  }
}
