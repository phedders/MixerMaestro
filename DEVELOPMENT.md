# Developing Mixer Maestro

This document covers building from source, the development servers, architecture,
tests, packaging and release automation. For installation and normal operation,
see [README.md](README.md).

## Prerequisites

- [Bun](https://bun.sh/) 1.4.5 or newer
- Node.js/npm only if you want to use tools that are not available through Bun
- Linux, macOS or Windows; cross-compilation for all supported targets works from
  Linux

```bash
bun install
```

## Build and run from source

```bash
cp mixer-maestro.example.json mixer-maestro.config.json
# set "mixer" to x32, xair, wing or sq, and "desk" to demo or host[:port]
bun run build:all
./dist-bin/mixer-maestro
```

`build:all` runs the TypeScript check, builds the web UIs, embeds their assets,
and compiles `server/all.ts` to `dist-bin/mixer-maestro` with Bun.

Cross-target builds:

```bash
BUN_TARGET=bun-linux-x64     bun run build:all
BUN_TARGET=bun-linux-arm64   bun run build:all
BUN_TARGET=bun-linux-x64-musl   bun run build:all
BUN_TARGET=bun-linux-arm64-musl bun run build:all
BUN_TARGET=bun-darwin-x64    bun run build:all
BUN_TARGET=bun-darwin-arm64  bun run build:all
BUN_TARGET=bun-windows-x64   bun run build:all
```

`VERSION=1.2.3` injects the release version into the compiled binary.

## Development servers

```bash
bun run dev        # Flows + Proxy servers
bun run dev:web    # Vite pages on http://localhost:5173
```

- Main: <http://localhost:5173/main.html>
- Flows: <http://localhost:5173/>
- Mixer: <http://localhost:5173/mixer.html>
- Proxy: <http://localhost:5173/proxy.html>
- Surfaces: <http://localhost:5173/surfaces.html>

Individual servers:

```bash
bun run dev:flows
bun run dev:proxy
bun run dev:mixer
```

## Project layout

```text
apps/
  main/          launcher, settings, users, auth status
  flows/         React flow UI + in-process bridge/API/WS
  mixer/         React mixing UI
  proxy/         console adapters, HTTP/WS API, embedded assets
  surfaces/      MCU/MIDI surface UI and server
packages/
  core/          OSC, X32, mixers, graph, policy and shared types
  ui/            shared web styles
scripts/         build, embed, package and release helpers
packaging/       nfpm/systemd/sysusers payload
docs/            user and protocol documentation
```

## How it works

```text
Browser (React + SVG)
   │  WebSocket JSON
   ▼
Bun server (ws + dgram/TCP)
   │  OSC over UDP / MIDI over TCP
   ▼
X32 / M32 / WING / SQ
```

The browser cannot open UDP sockets or MIDI interfaces, so the server owns the
console link and exposes a normalised HTTP/WebSocket API.

Key modules:

- `packages/core/osc.ts` — OSC encode/decode.
- `packages/core/x32/` — X32 identity, plans, parsing, meters and scene import.
- `packages/core/mixers.ts` — mixer family profiles.
- `apps/proxy/server/mixer-adapter.ts` — canonical ↔ native mixer translation.
- `apps/proxy/server/desk.ts` — generic OSC/UDP transport.
- `apps/proxy/server/sq-desk.ts` — Allen & Heath SQ MIDI/TCP transport.
- `packages/core/graph.ts` — snapshot → signal-flow graph.
- `apps/flows/src/lib/layout.ts` — graph layout, stereo pairing and spacing.
- `apps/surfaces/server/` — MCU/HUI/generic MIDI surface engine.

The canonical store uses X32-shaped paths (`/ch/01/mix/fader`, etc.) for every
mixer family; adapters translate to/from native OSC or MIDI.

## What gets downloaded

The X32 has no “dump everything” command, so the bridge queries roughly 1,967 OSC
parameters individually, 16 at a time:

- **Console / global config** — `/xinfo`, mono mode, routing mode, input block
  routing (`/config/routing/IN/*`). The routing blocks are resolved so a channel
  fed from AES50 A 5, AES50 B 12, Card 3 or USB 1 is labelled with that physical
  source instead of a generic input slot. In file mode these come from the
  scene's `/config` lines.
- **Channels 1–32** — name, colour, source, fader, pan, mute, main-st /
  main-mono sends and levels, insert on/selection/position, all 16 bus sends and
  the DCA bitmask. AUX 1–8 are also mirrored.
- **Buses 1–16** — name, colour, fader, pan, mute, main sends, insert, six
  matrix sends, DCA bitmask.
- **Matrices 1–6** — name, colour, fader, mute, insert.
- **Main L/R and M/C** — fader, mute, insert, matrix sends.
- **FX slots 1–8** — effect type, plus every insert that points at a slot.
- **DCA 1–8** — name, colour, fader, mute; membership comes from strip bitmasks.
- **Outputs 1–16** — `/outputs/main/NN/src`.

Values are normalised like the desk: `packages/core/level.ts` implements the
piecewise level → dB curve (`0` = −∞, `0.75` = 0 dB, `1.0` = +10 dB).

WING and SQ use the same canonical store through their adapters. See
[docs/mixers.md](docs/mixers.md) for their current coverage and limitations.

## Graph model

- **Nodes** are inputs, channels, buses, FX slots, main L/R, main M/C, matrices
  and physical outputs.
- **Edges** are typed: input feeds, bus sends, main sends, matrix sends, inserts
  and output routes.
- **−∞ is optional.** Routed connections whose level is 0.0 stay in the snapshot
  but are hidden by default. Turn on **Show silent routes** to draw them with a
  dashed line and an `-∞ dB` label. Sends that are switched off are not routes.
- **Muted routes are optional.** Routes leaving a muted strip are hidden by
  default. Incoming feeds stay visible, so a muted strip remains on the diagram
  with its MUTED badge.
- **Insert** edges are dashed and point at the FX slot; the effect return path is
  not drawn a second time.
- **DCA layer** overlays membership dots and can dim strips outside the selected
  DCA. DCA gain is a separate contribution, not folded into edge levels.
- **Values** are the gain at that routing stage, not cumulative chain gain.

## Tests and checks

```bash
bun run check             # tsc -b
bun test                  # all tests
bun run lint              # oxlint
```

The test suite covers OSC, X32 parsing/scenes, mixer adapters, X32/WING/SQ
transports, graph filters, stereo layout, MCU surfaces, auth, policy and config.

## Packaging

`docs/packaging.md` contains the full packaging notes. Common commands:

```bash
VERSION=0.7.13 bun run package:portable
VERSION=0.7.13 ARCH=amd64 nfpm package -f packaging/nfpm.yaml -p deb -t dist-pkg
VERSION=0.7.13 ARCH=amd64 nfpm package -f packaging/nfpm.yaml -p rpm -t dist-pkg
docker build -f Dockerfile -t mixer-maestro:local .
```

`packaging/nfpm.yaml` installs the binary, systemd unit, sysusers/tmpfiles entries,
config and docs. The container image uses a multi-stage Bun → Debian slim build.

### Release automation

`.github/workflows/release.yml` runs on `v*` tags and:

1. runs typecheck and tests,
2. builds native and cross-target binaries plus portable archives,
3. builds amd64/arm64 `.deb` and `.rpm`,
4. publishes multi-arch images to GHCR,
5. attaches packages and checksums to the GitHub release,
6. regenerates the APT/RPM repositories on `gh-pages`.

One-time repository settings and signing keys are documented in
[docs/packaging.md](docs/packaging.md). `.github/workflows/ci.yml` runs checks on
`main` and pull requests.

## Adding a mixer family

1. Add a profile to `packages/core/mixers.ts`.
2. Add an adapter in `apps/proxy/server/mixer-adapter.ts` or a transport for a
   non-OSC protocol.
3. Define the native refresh plan and canonical ↔ native mappings.
4. Add transport/decoder tests using a local fake console.
5. Document unsupported paths and hardware-test instructions in
   [docs/mixers.md](docs/mixers.md).

See [docs/mixers.md](docs/mixers.md) for the WING and SQ bring-up state.

## Scripts

| Command | Purpose |
| --- | --- |
| `bun run dev` | Flows + Proxy with hot reload |
| `bun run build:all` | Type-check, build UIs and compile the combined binary |
| `bun run build` | Type-check and build the web pages |
| `bun run start:binary` | Run `dist-bin/mixer-maestro` |
| `bun test` | Full test suite |
| `bun run lint` | Oxlint |
| `bun run dev:web` / `dev:flows` / `dev:proxy` | Run one side only |
| `bun scripts/embed-assets.mjs` | Regenerate embedded UI assets |

## Roadmap

- finish WING/SQ hardware validation and processor mappings
- MIDI learn for generic controllers and saved BCF/BCR presets
- Windows/macOS USB MIDI adapters and signed installers
- snippets/show indexes and folded USB backup formats
- effective gain including DCA and post-fader taps
- FX send routing, not only inserts

## Protocol references

- Unofficial X32/M32 OSC Remote Protocol, Patrick-Gilles Maillot.
- Bitfocus Companion X32 module docs.
- Behringer WING OSC Remote Protocols.
- Allen & Heath SQ MIDI Protocol.

X32, M32 and WING are trademarks of their respective owners. This project is
not affiliated with Behringer or Midas. SQ is a trademark of Allen & Heath.
