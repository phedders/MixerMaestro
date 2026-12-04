# Mixer Maestro

One Bun-compiled binary, one container image and one set of OS packages for the
Behringer X32 / Midas M32 ecosystem.

One public port, one auth session, one launcher.

| Path | App | Responsibility |
| --- | --- | --- |
| `/` | **Main** | Stats, app launcher, settings and local user management. |
| `/flows` | **Flows** | Read-only signal-flow explorer, scene import and I/O naming. |
| `/mixer` | **Mixer** | Web mixing desk: channels, buses, matrices, DCAs, sends, routing, scenes and access. |
| `/proxy` | **Proxy** | The only app connected to the desk: OSC/UDP, parameter store, auth, roles, policy and REST/WS API. |
| `/surfaces` | **Surfaces** | X-TOUCH, BCF2000, BCR2000, MCU, HUI/MUI and generic MIDI routing, modes and transport status. |

Proxy is the central service. Flows, Mixer and Surfaces are clients of its
parameter store and API; external integrations use the same Proxy API. It
remembers past desks, restores the one marked **Auto** at startup and retries a
dropped connection with 1–30 s exponential backoff. Everything is built as one
binary with all web UIs embedded.

![Mixer surface](docs/mixer.png)

## Build and run

```bash
bun install
cp mixer-maestro.example.json mixer-maestro.config.json
# set "desk": "demo" for an offline desk, or a real host:port
bun run build:all
./dist-bin/mixer-maestro
```

- Main menu: <http://localhost:8091/>
- Flows: <http://localhost:8091/flows/>
- Mixer: <http://localhost:8091/mixer/>
- Proxy health: <http://localhost:8091/proxy/api/health>

Without a config the Proxy starts in demo mode. The Proxy prints a generated
admin token on first start; add users and tokens to the config for repeatable
access.

Development:

```bash
bun run dev        # Flows + Proxy servers
bun run dev:web    # Vite pages on http://localhost:5173
```

- Main dev page: <http://localhost:5173/main.html>
- Flows dev page: <http://localhost:5173/>
- Mixer dev page: <http://localhost:5173/mixer.html>
- Proxy dev page: <http://localhost:5173/proxy.html>
- Surfaces dev page: <http://localhost:5173/surfaces.html>

## Apps

- **Flows** — the signal-flow explorer documented below, with contextual
  Mixer popovers and a full-window **Maximise** canvas mode.
- **Proxy** — see [docs/proxy.md](docs/proxy.md).
- **Surfaces** — see [docs/surfaces.md](docs/surfaces.md).
- **Mixer families** — X32, WING and SQ adapters and hardware-test notes are in
  [docs/mixers.md](docs/mixers.md).
- **Mixer** — the web control surface at `/mixer`.
- **Main** — the launcher, configuration and user management at `/`.

## Packaging

`bun run build:all` produces `dist-bin/mixer-maestro`. The combined app can be
shipped as an OCI image (Docker/Podman/Incus), Debian `.deb`, Red Hat `.rpm`,
and Windows/macOS binaries. See [docs/packaging.md](docs/packaging.md) and
[docs/mixer-maestro.md](docs/mixer-maestro.md).

## Flows

### Connecting a real console

1. Put the X32 and this machine on the same network.
2. Make sure UDP `10023` reaches the console.
3. Press **Scan** to broadcast `/xinfo` across every local IPv4 network and list
   the consoles that answer. Click a result to connect.
4. Or skip the scan and either set the host before starting:

   ```bash
   X32_HOST=192.168.1.100 bun run dev
   ```

   or enter the IP in the app and press **Connect**. The same button becomes
   **Disconnect** while a live session is active; disconnecting stops change
   monitoring and metering and clears the live snapshot from the canvas.

### Scanning for consoles

**Scan** enumerates every non-loopback IPv4 interface on the bridge machine,
sends `/xinfo` to each interface broadcast address (plus `255.255.255.255`) on
UDP `10023`, and collects replies for about 2.5 seconds. The result lists console
name, model, firmware and IP; clicking one fills the target and connects. Virtual
interfaces (Docker, VPN, etc.) are included — the panel shows exactly which
subnets were scanned.

The same scan is available over HTTP:

```bash
curl http://localhost:8091/flows/api/scan
```

```json
{
  "consoles": [
    { "host": "10.88.8.160", "name": "X32RACK-02-EA-B8", "model": "X32RACK", "firmware": "4.13" }
  ],
  "networks": ["10.88.8.0/24"]
}
```

Discovery uses broadcast, so a console must be on a reachable broadcast domain
or route; a desk behind a router that drops directed broadcasts will not answer.
Scanning never changes console state.

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `X32_HOST` | demo | Console IP or hostname |
| `X32_PORT` | `10023` | OSC port |
| `MIXER_MAESTRO_MIXER` | `x32` | `x32`, `wing` or `sq` |
| `FLOWS_PORT` | `8090` | Internal Flows port (loopback only) |

The bridge keeps the session alive with `/xremote` every 1.5 s, so a real
console can also push changes while it is connected. Press **Refresh** to take a
new full snapshot.

## Naming physical I/O

The console stores routing, not what is plugged into it. Switch to **I/O names**
in the top bar to keep that information in Mixer Maestro:

![I/O naming sheet](docs/io-sheet.png)

- Inputs: Local 1–32, AES50 A 1–48 (three 16-channel stage units), AES50 B 1–48,
  Card 1–32, USB 1–32, Aux 1–8.
- Outputs: Local 1–16, AES50 A/B 1–48, Card 1–32, USB 1–32, Aux 1–6, P16 1–16,
  AES/EBU 1–2.

Each bank and each 16-channel stage unit can be named (for example "SL S16"),
and each socket can have its own name. **Auto-name** fills a unit with
`<unit name> 1…16`; blank fields fall back to the console position. Names apply
immediately to input and output nodes on the flow diagram, including DOT/SVG
exports, and the sheet shows which channel is currently using each socket.

The sheet is **not stored on the desk**. It is kept in this browser
automatically, and **Save JSON / Load JSON** let you keep a copy next to a show
file or move it to another machine:

```json
{
  "version": 1,
  "name": "Main stage",
  "inputs": {
    "aes50a": {
      "name": "Stage left",
      "units": [
        { "name": "SL S16", "channels": ["Kick", "Snare", "Bass", ""] }
      ]
    }
  },
  "outputs": {
    "local": { "units": [{ "name": "FOH rack", "channels": ["FOH L", "FOH R"] }] }
  }
}
```

Partial files are accepted; missing banks/units/channels keep their defaults.
Names are applied on the client and never written to the console. Input names
apply wherever that physical socket feeds a channel, and local output names apply
to the 16 local outputs on the flow. The other banks (AES50 A/B, card, USB, P16,
AES) are kept in the sheet for documentation even when this version of the graph
does not draw those output nodes.

## Opening a scene file or desk backup

No console is required for this path.

1. Press **Open scene**.
2. Choose a `.scn` file, or a `.zip` containing scene files from a desk/show
   backup.
3. If the archive contains more than one scene, pick one from the list and press
   **Load scene**.

The imported file is parsed into the same snapshot shape as a live download:
channel names, sources, faders, mutes, bus/matrix/main sends, inserts, FX rack,
DCA membership and output routing. Scene values are stored in dB (`-oo` is
silence), so they are converted through the same `level` curve and the graph
drops every -∞ route exactly as it does for a live desk. Pressing **Refresh**
re-reads the last imported file.

The same path is available over HTTP:

```bash
curl --data-binary @show.scn \
  'http://localhost:8091/flows/api/import?name=show.scn'

# a backup with several scenes lists them first
curl --data-binary @backup.zip \
  'http://localhost:8091/flows/api/import?name=backup.zip'

# then choose one
curl --data-binary @backup.zip \
  'http://localhost:8091/flows/api/import?name=backup.zip&scene=show%2FScene%201.scn'
```

`.snp` snippets are partial recalls and are not supported yet; they need a base
snapshot to merge onto.

## What gets downloaded

The X32 has no "dump everything" command, so the bridge queries **1,967 OSC
parameters** individually (16 at a time):

- **Console / global config** — `/xinfo`, mono mode, routing mode, input block
  routing (`/config/routing/IN/*`). The routing blocks are resolved so a channel
  fed from AES50 A 5, AES50 B 12, Card 3 or USB 1 is labelled with that physical
  source instead of a generic input slot. In file mode these come from the
  scene's `/config` lines.
- **Channels 1-32** — name, colour, source, fader, pan, mute, main-st /
  main-mono sends and levels, insert on/selection/position, all 16 bus sends,
  DCA bitmask.
- **Buses 1-16** — name, colour, fader, pan, mute, main sends, insert, six
  matrix sends, DCA bitmask.
- **Matrices 1-6** — name, colour, fader, mute, insert.
- **Main L/R and M/C** — fader, mute, insert, matrix sends.
- **FX slots 1-8** — effect type, plus every insert that points at a slot.
- **DCA 1-8** — name, colour, fader, mute; membership comes from the strip
  bitmasks.
- **Outputs 1-16** — `/outputs/main/NN/src`, i.e. what each physical output is
  actually fed from.

Values are normalised exactly like the desk: see `shared/level.ts` for the
piecewise `level` → dB curve (`0` = -∞, `0.75` = 0 dB, `1.0` = +10 dB).

## How it works

```text
Browser (React + SVG)
   │  WebSocket JSON
   ▼
Node bridge (ws + dgram)
   │  OSC over UDP :10023
   ▼
X32 / M32
```

The browser cannot open a UDP socket, so `server/` is a small bridge:

- `server/x32/client.ts` — handshake (`/xinfo`), query transport, bulk download,
  `/xremote` keep-alive.
- `server/x32/plan.ts` — the flat parameter list described above.
- `server/x32/parse.ts` — raw OSC values → a typed `Snapshot`.
- `server/x32/meters.ts` — meter blob decoder and bus/channel/output/fx mapping.
- `server/x32/scene.ts` — `.scn` / zip backup reader. It translates positional
  scene lines into the same raw parameter map used by the live parser.
- `server/demo.ts` — the offline demo desk.
- `shared/graph.ts` — `Snapshot` → `FlowGraph`, including -∞ filtering, output
  routing, inserts and DCA membership.
- `src/` — the React UI. `src/lib/layout.ts` puts the graph in fixed layers
  (input → channel → bus → FX/main → matrix → output).

WebSocket protocol: `connect`, `refresh`, `status`, `progress`, `snapshot`,
`error` (see `shared/types.ts`). File import uses `POST /api/import`.

The UI shows the current source as **demo**, **live** or **file**.

## L/C/R main view

The desk reports its panning mode through `/config/mono/mode`. The **Main
output** selector under Layers is set to **Auto** by default and follows that
setting: `LR+M` gives Main L/R + Mono, while `LCR` gives separate Main L, Main C
and Main R nodes. You can override it to L/C/R or L/R + Mono at any time; the
override is a view preference and stays until you change it.

![L/C/R main view](docs/lcr-view.png)

In LCR view:

- Channel and bus pan (`-100…100`) distributes the main send: hard left feeds L,
  centre feeds C, hard right feeds R.
- Explicit `mix/mono` sends also feed C.
- Outputs routed to Main L, Main R or M/C connect to the matching L/C/R node.
- Main meters are mapped to L, R and C separately.
- Silent L/R legs produced by a centre pan are ordinary silent routes, so the
  **Show silent routes** layer reveals them.

The L→C→R distribution is a linear approximation of the console's LCR pan law;
the X32 does not expose a centre-divergence value over OSC. The `/config/mono/link`
setting is not folded into levels yet.

## Graph model

- **Nodes** are inputs, channels, buses, FX slots, main L/R, main M/C, matrices
  and physical outputs.
- **Edges** are typed: input feeds, bus sends, main sends, matrix sends, inserts
  and output routes.
- **-∞ is optional.** Routed connections whose level is 0.0 (-∞) stay in the
  snapshot but are hidden by default. Turn on **Show silent routes** to draw them
  with a dashed line and an `-∞ dB` label. Sends that are switched off are not
  routes and never become edges.
- **Muted routes are optional.** Routes *leaving* a muted strip are hidden by
  default. Turn on **Show muted routes** to include them. Incoming feeds stay
  visible either way, so a muted channel or bus is still on the diagram with its
  MUTED badge; only its downstream paths are cut.
- **Insert** edges are dashed and point at the FX slot; the effect's return path
  is not drawn a second time.
- **DCA layer** overlays each strip's DCA memberships as coloured dots and can
  dim everything a selected DCA does not control. DCA gain is shown as a
  separate contribution — it is not folded into the edge levels.
- **Values** on an edge are the gain at that routing stage (send level, matrix
  send level, etc.), not cumulative gain through the whole chain. Node badges
  show the strip fader.

Assumptions worth knowing:

- Channel/bus main sends use `mix/st` or `mix/mono` with `mix/mlevel`.
- Bus → main edges represent subgroup/main sends, not an inferred mode.
- FX slots are shown on the diagram only when inserted; configured but unused FX
  still appears in the **FX rack** list on the console panel.
- Matrix inputs are the bus/main → matrix sends that the desk exposes.

## Live metering and change monitoring

When connected to a real desk the bridge keeps `/xremote` alive, so it receives
console parameter pushes as well as meter data.

**Change monitoring** — faders, mutes, names, colours, sends, inserts, DCA
membership, routing and the output patch update the snapshot and graph
automatically. Changes are debounced to about five graph rebuilds per second so
fader moves stay smooth; selection, focus and the I/O sheet are preserved.

**Live meters** — turn on **Live meters** under Layers. The bridge subscribes to
the console's meter banks and forwards an aggregated frame at up to ~22 Hz:

| Bank | Contents |
| --- | --- |
| `/meters/2` | 16 bus masters, 6 matrices, main L/R, mono |
| `/meters/4` | 32 input channels, 16 local outputs |
| `/meters/9` | FX slot send/return meters |

Meter values are linear full-scale (0…1, with headroom up to 8). The UI converts
them to a -54…0 dB heat scale: green below roughly -23 dB, amber approaching
-11 dB, red near clipping. Flows take the colour of their source strip; insert
and output routes use the FX/output meter. Nodes also get a small level bar.
Meter traffic only flows to clients that enable the layer, and stops when the
client disconnects or the source is no longer a live console.

## Filters and focus

- Selecting a node highlights it and every directly linked node and edge, and
  dims the rest of the diagram. This makes the immediate fan-in/fan-out obvious
  without changing the filter. The automatic Main selection on first load does
  not dim anything until you pick a node yourself.
- Click empty canvas space to clear the selection and its link highlight.
  Dragging the canvas or clicking an edge keeps the current selection.
- Toggle whole sections and flow types off to reduce noise.
- **Show values** switches dB labels on edges and nodes.
- **Live meters** colours flows by live signal level (live console only).
- **Show silent routes** includes levels at -∞ (off by default).
- **Show muted routes** includes routes leaving muted strips (off by default).
  The footer and the pipe counts always reflect both choices.
- **DCA affects** enables the DCA overlay and legend.
- Double-click a node (or press **Zoom in**) to focus on it and its direct
  neighbours.
- Press **Filter chain** on a selected node to keep only the full signal chain
  through it: everything upstream that feeds it (back to the inputs) and
  everything downstream that it affects (through buses, matrices and main to the
  outputs). The breadcrumb shows the active chain and a **Clear** button restores
  the whole diagram. Chain and neighbourhood focus are separate modes.
- Mouse wheel zooms, drag pans, **Fit** re-frames the current graph.
- **Expand** hides the side panels and gives the diagram the full window width,
  which matters for a complete 32-channel show.
- **Stereo-linked pairs** for channels, buses and matrices are kept adjacent in
  their column and ringed by a soft matching glow with a small link connector.
  The links come from the desk's `/config/chlink`, `/config/buslink` and
  `/config/mtxlink` state, so they follow the console without manual setup.
  Focusing or selecting either half also keeps its partner visible.
- **Horizontal spread** (Layout, `1.00×`–`2.50×`) widens the gap between signal
  columns. Use it when many routes cross the same area; the graph re-fits and
  the value is remembered in the browser.

## Exporting for documentation

- **Export DOT** downloads the currently filtered graph as Graphviz DOT.
- **Export SVG** downloads the current filtered graph at full extent (not just the visible viewport) as SVG.
- The bridge also serves:

  ```bash
  curl http://localhost:8091/flows/api/graph.dot > mixer-maestro.dot
  curl 'http://localhost:8091/flows/api/graph.dot?values=0' > mixer-maestro-no-values.dot
  curl 'http://localhost:8091/flows/api/graph.dot?silent=1' > mixer-maestro-silent.dot
  curl 'http://localhost:8091/flows/api/graph.dot?muted=1' > mixer-maestro-muted.dot
  curl http://localhost:8091/flows/api/graph > mixer-maestro.json
  curl http://localhost:8091/flows/api/snapshot > console-snapshot.json
  curl --data-binary @show.scn 'http://localhost:8091/flows/api/import?name=show.scn'
  ```

```bash
dot -Tsvg mixer-maestro.dot -o mixer-maestro.svg
```

DOT uses a light palette for print; the in-app SVG uses the dark UI theme.
`/api/graph.dot` hides -∞ and muted routes by default; add `silent=1` and/or
`muted=1` to include them. The JSON graph endpoint keeps every edge and the UI
decides what to show.

## Scripts

| Command | Purpose |
| --- | --- |
| `bun run dev` | Flows + Proxy with hot reload |
| `bun run build:all` | Type-check, build UIs and compile the combined binary |
| `bun run build` | Type-check and build the web pages |
| `bun run start:binary` | Run `dist-bin/mixer-maestro` |
| `bun test` | 134 tests across Flows, Proxy, Surfaces and shared core |
| `bun run lint` | Oxlint |
| `bun run dev:web` / `dev:flows` / `dev:proxy` | Run one side only |

## Roadmap

- **Wing / other desks** — introduce a console profile (address plan + parser)
  behind the existing `Snapshot` contract. M32 already works; Wing needs its own
  profile.
- **Write support** — faders, mutes and sends, with optimistic updates.
- **Meter refinements** — peak hold, per-edge send levels (`/meters/7`) and
  selectable ballistics.
- **Documentation bundles** — one command that emits DOT, SVG, a README section
  and the raw snapshot for a show file.
- **Snippets and show indexes** — merge `.snp` onto a base scene and read `.shw`
  scene/snippet lists.
- **Backup formats** — folded USB backups / tar archives, not just zip.
- **I/O sheet in the show file** — bundle the JSON with a show and offer it
  alongside DOT/SVG documentation exports.
- **Effective gain** — include DCA and post-fader tap math per route.
- **FX send routing** — model FX used as sends, not only as inserts.

## Protocol references

- Unofficial X32/M32 OSC Remote Protocol, Patrick-Gilles Maillot.
- Bitfocus Companion X32 module docs (routing/address structure).

X32, M32 and Wing are trademarks of their respective owners. This project is
not affiliated with Behringer or Midas.
