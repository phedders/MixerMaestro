# Adding Wing and SQ support — exploration

This note maps the published protocols for the **Behringer WING** and the
**Allen & Heath SQ** series onto the existing `Snapshot -> buildGraph` contract,
and proposes a phased implementation.

## Bottom line

| Desk | Protocol fit | What we can show | Main gaps |
| --- | --- | --- | --- |
| X32 / M32 | OSC/UDP `10023` + `/xinfo` discovery | Everything today | — |
| WING | OSC/UDP `2223`, `WING?` beacon on `2222`, binary meter stream | Full flow graph, names, colours, DCA, FX, 4 mains, meters, live changes | New address plan/parser, richer routing model, meter codec |
| SQ-5/6/7 | MIDI over TCP `51325`, NRPN only | Input -> mix/LR/FX routing, mix/LR -> matrix, levels, mutes, pan/balance | No channel names, no meters, no inserts/output patch, no discovery in the public protocol |

**Recommendation:** implement WING first. It is a genuine full-fidelity target
and reuses most of the existing graph and UI. Add SQ afterwards as an explicit
*"routing + levels"* mode, with capability badges in the UI so missing names,
meters and inserts are not mistaken for bugs.

## What the app consumes today

The graph is already mostly desk-agnostic: `shared/graph.ts` takes a `Snapshot`
and emits `FlowGraph` nodes/edges. The X32 specifics are concentrated in:

- `server/x32/client.ts` — OSC UDP connection, queries, meter subscription.
- `server/x32/plan.ts` — X32 address list.
- `server/x32/parse.ts` — X32 address -> `Snapshot`.
- `server/x32/maps.ts` — X32 source/output enums, colours, inserts.
- `server/x32/meters.ts` — X32 `/meters/2|4|9` blob layout.
- `server/x32/activity.ts` — X32 meter layout -> graph node activity.
- `server/x32/discover.ts` — `/xinfo` broadcast scan.
- `server/x32/scene.ts` — `.scn` / zip import.
- `server/demo.ts` — fixed 32/16/6/8 topology.
- `server/index.ts` — hard-wired to the X32 client, planner, parser, demo,
  scanner and scene importer.
- `src/lib/io.ts` — X32 socket/bank definitions.
- UI labels such as “Behringer X32 / Midas M32”, the default port and “UDP” in
  `src/App.tsx` / `src/components/DetailsPanel.tsx`.

Everything else (`shared/graph.ts`, filters, layout, DOT/SVG export, React
graph) is generic enough to keep.

What the app needs from any desk:

1. identity and model;
2. channel topology (count, names, colours, sources);
3. strip state (fader, mute, pan, main/matrix/FX sends);
4. bus/matrix/main state and routing;
5. inserts and FX slots;
6. DCA membership;
7. physical output patch;
8. optional meters and live change events;
9. optional offline scene import.

## WING

### Transport and discovery

- OSC over **UDP 2223**.
- Native/control traffic also uses TCP/UDP **2222**.
- Discovery is a 5-byte datagram `WING?` sent to UDP **2222**. The reply is
  ASCII: `WING,<ip>,<name>,<model>,<serial>,<firmware>`.
- `/?` returns a comma-separated identity string:
  `WING,<ip>,<PGM>,<model>,<serial>,<firmware>`.
- There is no `/xinfo`; the X32 discovery and identity code cannot be reused
  directly.

### Topology

| Block | Count | Address root |
| --- | --- | --- |
| Input channels | 40 | `/ch/1..40/...` |
| Aux channels | 8 | `/aux/1..8/...` |
| Input buses | 16 | `/bus/1..16/...` |
| Main buses | 4 | `/main/1..4/...` |
| Matrices | 8 | `/mtx/1..8/...` |
| DCA | 16 | `/dca/1..16/...` |
| Mute groups | 8 | `/mgrp/1..8/...` |
| FX processors | 16 | `/fx/1..16/...` |
| Stereo inserts | 16 | pre/post insert slots |

The 48 "channels" are 40 `/ch` strips plus 8 `/aux` strips. The app should
present them as one 48-channel bank, with the aux strips marked.

### Values and addresses

| Item | Address | Encoding |
| --- | --- | --- |
| Name | `/ch/N/name`, `/bus/N/name`, ... | string |
| Colour | `/ch/N/col`, ... | int 1..18 (WING palette) |
| Fader | `/ch/N/fdr` | returns `,sff` = ascii, raw 0..1, dB -144..+10 |
| Mute | `/ch/N/mute` | returns `,sfi` = ascii, raw float, int 0/1 |
| Pan | `/ch/N/pan` | float -100..100 |
| Main sends | `/ch/N/main/1..4/on`, `/lvl` | int, dB float |
| Bus sends | `/ch/N/send/1..16/on`, `/lvl` | int, dB float |
| Matrix sends | `/ch/N/send/MX1..8/on`, `/lvl` | int, dB float |
| Bus -> matrix | `/bus/N/send/MX1..8/...` | int, dB |
| Main -> matrix | `/main/N/send/MX1..8/...` | int, dB |
| Pre-insert | `/ch/N/preins/on`, `/preins/ins` | int, FX slot |
| Post-insert | `/ch/N/postins/on`, `/postins/ins` | int, FX slot |
| Tags | `/ch/N/tags` | string; `#D1`..`#D16` = DCA membership |

Important parser difference: WING float replies are **three arguments**
(ascii representation, raw float, real dB). The existing X32 `numeric()` helper
takes the first argument and would read `"-oo"` as `0`. A WING parser must
select the dB float (or the raw value and convert). Integer replies are
`,sfi` and need the same treatment.

A node dump (`/ch/1` with the string argument `*`) returns every parameter for
that strip as one flat string. It is efficient but brittle; the implementation
should prefer one query per leaf, at least for the first version.

### Routing model

WING has more routing dimensions than the current `Snapshot`:

- channel -> 16 buses;
- channel -> 8 matrices;
- channel -> 4 mains;
- bus -> 8 matrices;
- main -> 8 matrices;
- FX returns -> buses/mains (and FX sends from channels).
- DCA membership is tag-based (`#D1`..`#D16`), not a bitmask written to a
  dedicated parameter.

The current graph supports channel -> bus, bus -> matrix, bus/main -> main and
inserts. It needs optional `matrixSends` and `fxSends` on channels, plus FX
return routes, before WING is faithful.

### Metering

WING meters are **not OSC**. The console sends binary UDP packets:

- set the client UDP port with token `0xd3 <port>`;
- set/renew a 4-byte report id with `0xd4 <id>`;
- define a collection between `0xdc` and `0xde` using tokens for channel
  (`0xa0`), aux (`0xa1`), bus (`0xa2`), main (`0xa3`), matrix (`0xa4`), DCA
  (`0xa5`), FX (`0xa6`), source (`0xa7`) and output (`0xa8`);
- each packet starts with the 4-byte report id, followed by signed 16-bit
  big-endian words in **1/256 dB**;
- requests expire after 5 seconds and must be renewed.

The current `MeterFrame` stores linear amplitude (X32 style), so WING values
must be converted: `amplitude = 10 ** ((raw / 256) / 20)`.

### Live changes

WING supports one OSC subscription at a time. Send `/*S~` (or `/*s~`) and renew
it before 10 seconds. `/*S~` delivers native single values, which fits the
existing raw-map + rebuild approach. The X32 `/xremote` keepalive is not
applicable.

### Offline scenes

WING `.snap` files are JSON (roughly 800 KB, 30k+ parameters) with `ae_data`
and `ce_data` sections. A full parser is possible, but the first version can
support live WING only and add scene import later. A focused subset (channels,
buses, mains, matrices, DCA tags, sends, names) is enough for the graph.

## Allen & Heath SQ

### Transport and discovery

- MIDI over a raw **TCP** stream on port **51325**.
- No OSC and no documented broadcast discovery. The user must enter the IP.
- One MIDI channel is used for desk control; the default is channel 1
  (status `0xB0`).
- On connect the SQ pushes a burst of surface state. **Drain it before
  sending.** Writing first can reset the connection.
- NRPN (CC 99/98 for parameter, CC 6/38 for value) carries mutes, levels, pan
  and assignments. A “get” is CC 96 = `0x7F`.

### Topology

| Block | Count |
| --- | --- |
| Input channels | 48 |
| Mix buses (“groups”) | 12 |
| Main | LR |
| Matrices | 3 stereo |
| FX returns | 8 stereo |
| FX sends | 4 |
| DCA | 8 |
| Mute groups | 8 |
| MIDI fader strips | 32 |

Local socket counts vary by model (SQ-5/6/7), but the 48 input channels are a
fixed processing topology sourced from local, dSnake/DX, USB or an option card.

### What the MIDI protocol gives us

- Mutes for inputs, groups, FX returns, LR, auxes, FX sends, matrices, DCAs and
  mute groups.
- Levels for input -> LR/aux, group -> LR/aux, FX return -> LR/aux,
  input/group -> FX sends, and LR/aux/group -> matrix.
- Pan/balance for the same routes.
- Assign on/off for the same routes.
- Scene recall (bank select + program change).

The official tables are regular but contain layout quirks (for example the
input -> aux level block wraps after input 5). **Do not hand-code formulas from
the prose.** Generate a checked-in parameter map from the official PDF tables
and test it against the documented examples.

### What it does not give us

The published MIDI protocol does not expose:

- channel names or colours;
- meters;
- inserts or FX types;
- physical output patch;
- DCA membership;
- a discovery/identity query.

So SQ support is a routing/levels/mutes graph with synthetic labels
(`Ip 1`, `Aux 1`, ...). The UI must say so. If names are important, a later
feature could overlay a user-maintained label sheet (the existing I/O sheet is
X32-specific and would need a platform-neutral model).

### Connection caveat

The SQ’s MIDI-over-TCP port may be exclusive or limited. The app should open one
connection, keep it alive, and close it cleanly. Do not poll aggressively.

## Proposed architecture

### 1. Desk profile types

Add `shared/desks.ts`:

```ts
export type DeskPlatform = 'x32' | 'xair' | 'wing' | 'sq'

export interface DeskCapabilities {
  discovery: 'xinfo' | 'wing-beacon' | 'none'
  meters: boolean
  channelNames: boolean
  colours: boolean
  inserts: boolean
  outputPatch: boolean
  dcas: boolean
  lcr: boolean
  sceneImport: ('x32-scn' | 'wing-snap')[]
  ioNaming: boolean
}

export interface DeskProfile {
  id: DeskPlatform
  label: string
  models: string[]
  transport: 'osc-udp' | 'midi-tcp'
  defaultPort: number
  capabilities: DeskCapabilities
}
```

Extend `ConsoleInfo` with `platform`, `transport` and `capabilities`.

### 2. Adapter interface

Put desk implementations behind one interface, for example
`server/desks/adapter.ts`:

```ts
export interface DeskSession {
  identity: ConsoleIdentity
  read(onProgress?: (done: number, total: number) => void): Promise<Snapshot>
  onChange?(handler: () => void): void
  meters?: {
    start(onPacket: (values: number[]) => void): void
    stop(): void
  }
  close(): void
}

export interface DeskAdapter {
  profile: DeskProfile
  connect(options: { host: string; port: number }): Promise<DeskSession>
  demo(): Snapshot
  scan?(): Promise<DiscoveredConsole[]>
  importScene?(text: string, name: string): { sceneName: string; snapshot: Snapshot }
}
```

Keep `server/x32/` in place and wrap it first; move files only after the
abstraction is stable. Add `server/desks/wing/` and `server/desks/sq/`.

### 3. Snapshot extensions

Keep the existing shape and add optional fields:

```ts
interface ChannelState {
  matrixSends?: SendState[]
  fxSends?: SendState[]
}

interface BusState {
  busSends?: SendState[]      // SQ group -> aux
}

interface FxSlotState {
  id: number
  type: string
  returns?: SendState[]       // FX return -> bus/main
}

interface OutputState {
  id: number
  sourceIndex: number
  sourceLabel: string
  targetId?: string           // resolved node id, e.g. "bus:3"
}
```

Also allow `MainState.id` to be a string (`st`, `m`, or `1`..`4`) and raise the
DCA loop from 8 to 16.

`MeterFrame` currently hard-codes X32-sized arrays and fixed `mainSt`/`mainM`
fields. Make the meter payload topology-aware (arrays sized from the active
profile, or keyed by node id) and update `FlowGraph` / `activity` to look up by
node id rather than fixed indices.

### 4. Graph changes

- Emit edges for `matrixSends` and `fxSends` (new `fxsend` kind).
- Emit FX return nodes/edges (new `fxreturn` kind) when an FX slot is used as a
  send rather than an insert.
- Use `OutputState.targetId` instead of the X32-only `outputSourceTarget()`
  enum. Each adapter resolves its own source enum.
- Only enable LCR when the profile says the desk supports it. WING’s four mains
  should render as Main 1..4, not as L/R/C.
- Keep node `address` optional and let adapters supply their own parameter path.

### 5. Bridge

`server/index.ts` should:

- accept `platform` in the `connect` message;
- dispatch to the selected adapter;
- use `session.read()` instead of X32-specific plan/parse calls;
- gate metering and activity on `session.meters`;
- expose `platform`/`capabilities` in `/health` and `/api/scan`;
- route `/api/import` by detected file type.

### 6. UI

- Add a platform selector to the connect form with defaults:
  X32/M32 `10023`, WING `2223`, SQ `51325`.
- Show the detected platform and transport.
- Drive feature visibility from capabilities: meters, active-only, LCR,
  scene import, I/O naming.
- Add a small capability line in the console card, e.g.
  `WING · OSC · meters · names · 16 DCA`.
- Scan results include a platform badge; SQ is manual-connect only.

## Phased plan

### Phase 0 — abstraction, no behaviour change (1–2 days)

- Add `DeskPlatform`, `DeskCapabilities`, `DeskAdapter` and a registry.
- Wrap the existing X32 client/parser/demo/scanner/importer behind the adapter.
- Add `platform`/capabilities to `ConsoleInfo`; default to X32.
- Keep all 61 X32 tests green and the compiled binary working.

**Done when:** the X32 flow is byte-for-byte equivalent and the UI can select
X32/M32.

### Phase 1 — WING live read, demo and discovery (3–4 days)

- WING OSC client on 2223 with `/?` identity and leaf queries.
- WING address plan for 40 ch + 8 aux, 16 bus, 8 matrix, 4 main, 16 DCA,
  16 FX.
- WING parser: `,sff`/`,sfi` value selection, names, colours, tags -> DCA mask,
  source routing, sends, inserts.
- `WING?` beacon scanner on 2222.
- WING demo snapshot (smaller but representative).
- Graph extensions for matrix sends and dynamic mains.

**Done when:** a WING demo renders correctly, discovery lists a WING, and a
recorded WING fixture produces the expected node/edge counts.

### Phase 2 — WING meters and live changes (1–2 days)

- Binary meter request/renew/decoder, dB -> amplitude.
- `/*S~` subscription and renewal.
- Meter/activity routing for 48 channels, 16 buses, 4 mains, 8 matrices,
  16 DCA, 16 FX.

**Done when:** demo/live meters animate the WING graph and parameter changes
rebuild it within ~200 ms.

### Phase 3 — SQ live read and demo (3–4 days)

- MIDI-over-TCP client with connect drain and NRPN encode/decode.
- Generated parameter map from the official tables.
- SQ parser: 48 inputs, 12 buses, LR, 3 matrices, 8 FX returns, 4 FX sends,
  8 DCA.
- Synthetic names; no meters/inserts/output patch.
- SQ demo snapshot.

**Done when:** an SQ connects, reads levels/mutes/pan/assignments, and renders
a routing graph. UI clearly marks unsupported features.

### Phase 4 — scene import and capability UI (3–5 days)

- WING `.snap` JSON subset importer.
- Platform-aware import picker and errors.
- Capability-driven UI (hide meters/active/LCR/IO where unsupported).
- Optional: platform-neutral label sheet for SQ names.

### Phase 5 — hardware validation (2–3 days)

WING Standard/Rack/Compact and SQ-5/6/7, firmware variations, reconnects,
meter timing, large graph performance.

**Total:** roughly 2–3 weeks for a solid Wing + SQ routing mode; Wing
fidelity first.

## Testing strategy

No hardware is required for most of the work:

- **Wing:** recorded OSC fixture per strip and a golden `Snapshot`; meter packet
  fixture decoded to known dB; beacon reply fixture; graph snapshot test.
- **SQ:** NRPN encode/decode tests, a generated parameter-table test that checks
  the documented examples, and a synthetic response stream -> `Snapshot` test.
- **Regression:** existing X32 tests, binary build, the combined port and the
  WebSocket demo/bridge smoke tests.

Hardware checklist:

- WING 2.x and 3.x, Standard/Rack/Compact; confirm meter report-id behaviour
  and subscription renewal.
- SQ-5/6/7; confirm connect burst drain, MIDI channel setting, audio vs linear
  fader law, and whether the TCP port tolerates a second client.
- Reconnect after cable pull and after desk reboot.

## Risks and open questions

1. **WING firmware drift.** The published protocol is 3.1; older firmware may
   differ in FX slots, DCA count and meter tokens. Keep every address plan
   versioned and fall back gracefully on missing replies.
2. **WING single OSC subscription.** Another app can steal it. Renew and
   detect silence; don’t rely on events for correctness.
3. **WING value triples.** The parser must not use the X32 “first argument”
   convention.
4. **SQ expectations.** No names or meters is a product limitation, not a bug.
   The UI must be explicit, or users will assume the app is broken.
5. **SQ TCP exclusivity.** If the port only accepts one client, A&H MIDI
   Control or a DAW may conflict. Show a clear error and retry guidance.
6. **SQ parameter map quirks.** Generate from tables; do not derive formulas
   from prose.
7. **Port collisions.** WING uses 2222/2223; Mixer Maestro currently listens on
   10023. No conflict, but document both.
8. **Graph layout.** FX send/return edges cross the current fixed
   input -> channel -> bus -> main/matrix tiers. Expect a layout pass and new
   edge-kind colours/labels.
9. **Offline SQ.** There is no public scene-file format equivalent to `.scn`;
   SQ import is out of scope unless A&H documents one.

## References

- WING Remote Protocols 3.1, Patrick-Gilles Maillot:
  <https://digital-mixing.com/en/base/console/behringer-wing-en/documents/wing-remote-protocols-3-1>
- Allen & Heath SQ MIDI Protocol, Issue 5:
  <https://allen-heath.com/content/uploads/2023/11/SQ-MIDI-Protocol-Issue5.pdf>
- Allen & Heath, “SQ. MIDI and DAW Control”:
  <https://support.allen-heath.com/hc/en-gb/articles/45947110744465-SQ-MIDI-and-DAW-Control>
