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

## Target layout

```text
apps/
  proxy/       server: OSC/UDP, store, auth, policy, HTTP/WS
  flows/       server page + React UI
  surfaces/    MCU engine, transports, mode layout + UI
  mixer/       React UI
packages/
  core/        OSC codec, X32 maps, meters, identity, shared types
  auth/        users, roles, sessions, login rate limiting
  ui/          shared React components and design tokens
  config/      JSON schema, defaults, environment handling
server/
  all.ts       single Bun entry: start Proxy, then mount every app
```

The exact folder move can be done incrementally; the current `server/xremote/`
becomes `apps/proxy`, `server/surfaces/` becomes `apps/surfaces`, and
`server/index.ts` becomes `apps/flows`.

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
- Build: `bun run build:all` → `dist-bin/x32-flows` (combined; rename later).
- Container: `Dockerfile.xremote` (rename later).
- Packages: `packaging/nfpm.yaml` (deb/rpm).
- Both frontends embedded in the binary.

## Migration order

1. Rename the project and package identities.
2. Move shared protocol/store/auth code into `packages/core` and `packages/auth`.
3. Introduce a Proxy service interface and make Flows a consumer (partially
   started by the "Connect flows through xremote-switch" commit).
4. Move the current mixer UI under the Proxy origin and same session.
5. Move Surfaces under the new structure; add RTP/ALSA transports.
6. Rename build outputs, container, packages and docs.
7. Keep one release matrix: Linux/Windows/macOS binaries, OCI image, deb/rpm.

## Current state

The packaging and xremote/surfaces work is committed on branch
`mixer-maestro` (`46be590`, plus this note). The combined binary and the
container/deb/rpm packaging already start both apps from one process.
