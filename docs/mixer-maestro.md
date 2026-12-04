# Mixer Maestro

Working name for the super-project containing everything currently in this
repository. It builds as one Bun binary, one container image and one set of OS
packages.

## Apps

| App | Path | Responsibility |
| --- | --- | --- |
| **Main** | `/` | Stats, app launcher, settings, local user management and auth status. |
| **Proxy** | `/proxy` | Central X32/Xremote connection, parameter store, authentication, roles, sessions, event bus, REST/WS API, UDP proxy, policy. |
| **Flows** | `/flows` | Read-only signal-flow explorer and I/O naming. Gets console data through Proxy. |
| **Surfaces** | `/surfaces` | X-TOUCH / EXTENDER routing, bank groups, modes, bindings and admin. Uses Proxy for reads/writes and auth. |
| **Mixer** | `/mixer` | Web mixing-desk UI: channels, buses, DCAs, sends, routing, scenes, access. Uses Proxy for everything. |

Proxy is the only app that talks to the desk. Everything is served from one
public port; Flows runs inside the Proxy process and its API/WebSocket are
served under `/flows` behind the shared session.

## Layout

```text
apps/
  main/            launcher, settings, users, auth status
  proxy/server/    OSC/UDP, store, auth, policy, HTTP/WS
  proxy/ui/        Proxy status/admin page
  flows/           server + React UI
  surfaces/server/ MCU engine, transports, mode layout
  surfaces/ui/     Surfaces status/admin shell
  mixer/           React UI
packages/
  core/            OSC codec, X32 maps, meters, identity, shared types
  core/x32/        X32 client, discovery, parse, scene, meters
  ui/              shared design tokens/base CSS
server/
  all.ts           single Bun entry: start Proxy, then Flows
```

Further extraction (`packages/auth`, `packages/config`, shared UI components)
can happen without changing app boundaries.

## Mixer strips

Each channel or bus strip header is two rows: the strip number plus action icons
on top, and the full name underneath. The signal-flow icon opens the contextual
Flows view through Proxy; the sliders icon opens the channel/bus configuration
popup.

The **Channels** page shows the 32 input channels followed by the 8 AUX inputs
from `/auxin/01…08`. AUX strips have the same fader, mute, name, colour, bus
sends and configuration popup; their popup shows the AUX-specific input trim,
invert and 4-band EQ instead of controls the desk does not expose for AUX.

The channel/bus detail panel can be toggled between a floating right-hand
overlay and a docked panel that becomes part of the page layout. Docked mode
shrinks the strip area so the grid reflows into more rows instead of hiding
strips underneath the panel; the choice is remembered in browser storage.

Input and AUX channel strips also carry an **EQ** icon. It opens a centred
processing window with a draggable graphical EQ, band type selection and a live
response curve. On wide screens the Low cut, Gate and Compressor panels sit
beside the graph; on narrower screens they become tabs. Dragging a band changes
frequency and gain, and the mouse wheel over a band changes Q. The header
contains EQ enable, Reload and Close.

Gate and compressor each have a draggable transfer-curve graph: drag the
threshold handle horizontally, the gate range handle vertically, or the
compressor ratio handle vertically. Attack/hold/release and fine range/ratio
controls remain below each graph.

The channel/bus side panel adds **Graph ↗** actions to its Gate, Dynamics and EQ
sections. They open the same processing window directly on that panel (or with
the panel visible in the wide layout).

DCA, bus and matrix strips carry a **spill** icon. It switches to the related
view and filters it to the connected strips:
- DCA → input channels whose DCA membership bit is set;
- bus → input channels and AUX inputs with an enabled, non-silent send to that bus;
- matrix → buses with an enabled, non-silent send to that matrix.

A routing counts when the source strip is not muted, the send is on, and its
level is above -∞. The spill banner shows the target and count; **Show all**
clears the filter.

The configuration popup reads input gain/trim, low-cut filter, gate, dynamics,
insert and EQ values on demand from the desk, converts the desk's normalised
`0..1` floats back to dB/Hz/ms/ratios, and keeps the existing fader, pan, sends
and DCA controls. **Reload** re-reads the snapshot after changes made on the
console.

## Flows shortcuts

Every Mixer object that maps to a Flows node (channels, buses, matrices, mains,
FX slots and outputs) carries a small Flows icon. It opens an embedded Flows
view filtered around that object:

- `focus` — the object and its direct neighbours;
- `chain` — the full upstream/downstream path;
- `embed=1` — drops the Flows topbar, console bar and footer, and starts with
  the filter panel collapsed. The parent header owns the context.
- **Maximise** — sits next to **Expand** in the canvas toolbar. It hides the
  Flows header, console bar, footer and side panels; in the Mixer popover it
  also asks the parent to hide the dialog header, giving a true full-window
  canvas. **Restore** brings the chrome back.

The same pattern should be used by Surfaces/Main wherever an object has a
stable Flows node id (`ch:1`, `bus:2`, `mtx:1`, `main:st`, `fx:3`, `out:1`).

Stereo-linked channels, buses and matrices are read from `/config/chlink`,
`/config/buslink` and `/config/mtxlink`. Each pair is laid out next to its
partner and gets a coloured glow plus a small link connector in the flow graph.
Selecting or focusing either half keeps the partner in view. The **Horizontal
spread** control in Layout (1.00×–4.00×, default 2.00×) increases the distance
between flow columns when many routes overlap, and is persisted in browser
storage.

Embedded apps drop their own navigation/header (`embed=1`): Main, Proxy and
Surfaces hide their top bars, Mixer hides the rail and compacts its status
strip, and Flows hides its topbar/console/footer. A host shell should provide
the single outer header rather than stacking two.

## Shared authentication

- One user/token/session implementation, owned by Proxy.
- Flows, Surfaces and Mixer use the same cookie/API session and role checks.
- Surface hardware gets an operator/admin role through the same policy.
- Access rules, UDP ACLs and web users stay in the Proxy config.
- External integrations use the same REST/WS control plane; MQTT later.
- Service Maestro assertions are verified when `serviceMaestroSecret` (or
  `SERVICE_MAESTRO_SECRET` / `SM_MIXER_MAESTRO_SECRET`) matches the assertion
  secret. Grants from the `mixerMaestro` claim override the local role presets.

### Service Maestro assertion flow

Service Maestro signs a short-lived HS256 JWT with `iss: service-maestro`,
`aud: mixer-maestro`, `sub`, `username` and a `mixerMaestro` grant map. Mixer
Maestro verifies it with the shared secret and then either:

- exchanges it at `POST /proxy/api/session/assertion` for a short-lived signed
  session cookie (the embedded Main/Mixer pages do this automatically from the
  `?token=` bootstrap and from the `mixer-maestro:auth` postMessage), or
- accepts it directly on API and WebSocket requests as
  `X-Mixer-Maestro-Assertion: <jwt>` or `?token=<jwt>`.

Grant levels are `none`, `view`, `control` and `admin`. App path and API access
is checked per grant: `/flows`, `/mixer`, `/proxy` and `/surfaces` require the
matching grant, and Proxy administration requires `proxy: admin`. A session
exchange is capped to the assertion's remaining lifetime.

Configure both sides with the same long random value:

```bash
# Service Maestro
SM_MIXER_MAESTRO_SECRET=...
# Mixer Maestro
SERVICE_MAESTRO_SECRET=...
```

In the JSON config the Mixer Maestro key is `serviceMaestroSecret`. Empty
disables assertion acceptance and keeps local token login unchanged. For
cross-origin iframe embedding, add the Service Maestro origin to
`frameAncestors` (or `MIXER_MAESTRO_FRAME_ANCESTORS`); this switches the CSP
`frame-ancestors` allow-list and removes `X-Frame-Options: SAMEORIGIN`.
Same-origin embedding is always allowed, so the Mixer can keep opening its
embedded Flows view when Mixer Maestro is itself embedded by Service Maestro.

## Single binary

`server/all.ts` starts the combined Proxy process, which includes Flows,
Surfaces and Mixer.

- One public port (8091 by default): `/` main, `/flows`, `/mixer`, `/proxy`,
  `/surfaces`.
- Flows runs in-process; its `/flows/api` and `/flows/ws` are served by Proxy
  behind the shared session. There is no internal 8090 listener in the combined
  binary.
- Mixer and Surfaces are served by Proxy on the same origin.
- Build: `bun run build:all` → `dist-bin/mixer-maestro` (combined).
- Container: `Dockerfile` .
- Packages: `packaging/nfpm.yaml` (deb/rpm).
- Both frontends embedded in the binary.

## Status

Done:

1. Project and package identities renamed to Mixer Maestro.
2. Source split into `apps/flows`, `apps/proxy`, `apps/surfaces` and
   `apps/mixer`, with shared code under `packages/core` and `packages/ui`.
3. Flows consumes Proxy for console data and status.
4. Mixer uses the Proxy API/WS and session cookie.
5. One public port with `/` main menu, `/flows`, `/mixer`, `/proxy` and
   `/surfaces`.
6. Combined Bun binary, container, deb and rpm build and run all apps.
7. Release artifacts are named `mixer-maestro`.
8. Proxy remembers previous desks with an exclusive auto-connect flag and
   retries dropped connections with 1–30 s exponential backoff plus countdown.

Next:

1. Add local passkeys/OAuth2 for standalone installs.
3. Build the Surfaces binding editor and add RTP/ALSA transports.
4. Add Windows/macOS USB MIDI FFI and signed MSI/PKG artifacts.

## Current state

The split and packaging are on `main`. `bun run build:all` produces
`dist-bin/mixer-maestro`; the same binary is used by the OCI image and the
Debian/RPM packages, and all of them start Flows and Proxy from one process.
