# Mixer Maestro

Working name for the super-project containing everything currently in this
repository. It builds as one Bun binary, one container image and one set of OS
packages.

## Apps

| App | Responsibility |
| --- | --- |
| **Proxy** | Central X32/Xremote connection, parameter store, authentication, roles, sessions, event bus, REST/WS API, UDP proxy, policy. |
| **Flows** | Read-only signal-flow explorer and I/O naming. Gets console data through Proxy. |
| **Surfaces** | X-TOUCH / EXTENDER routing, bank groups, modes, bindings and admin. Uses Proxy for reads/writes and auth. |
| **Mixer** | Web mixing-desk UI: channels, buses, DCAs, sends, routing, scenes, access. Uses Proxy for everything. |

Proxy is the only app that talks to the desk. The other apps are clients of its
store and API, whether in-process or over HTTP/WebSocket.

## Layout

```text
apps/
  proxy/server/    OSC/UDP, store, auth, policy, HTTP/WS
  flows/           server + React UI
  surfaces/server/ MCU engine, transports, mode layout (UI next)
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

## Shared authentication

- One user/token/session implementation, owned by Proxy.
- Flows, Surfaces and Mixer use the same cookie/API session and role checks.
- Surface hardware gets an operator/admin role through the same policy.
- Access rules, UDP ACLs and web users stay in the Proxy config.
- External integrations use the same REST/WS control plane; MQTT later.

## Single binary

`server/all.ts` starts Proxy first, then Flows, Surfaces and Mixer.

- Proxy: 8091 by default.
- Flows: 8090 by default.
- Mixer and Surfaces should mount under Proxy (for session sharing) or their
  own ports using the Proxy base API; prefer same-origin under `/mixer` and
  `/surfaces` if possible.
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
5. Combined Bun binary, container, deb and rpm build and run both apps.
6. Release artifacts are named `mixer-maestro`.

Next:

1. Extract auth/config into `packages/auth` and `packages/config`.
2. Move Flows behind the Proxy session (shared login/role gate).
3. Build the Surfaces admin UI and add RTP/ALSA transports.
4. Add Windows/macOS USB MIDI FFI and signed MSI/PKG artifacts.

## Current state

The split and packaging are on `main`. `bun run build:all` produces
`dist-bin/mixer-maestro`; the same binary is used by the OCI image and the
Debian/RPM packages, and all of them start Flows and Proxy from one process.
