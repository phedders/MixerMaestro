# Mixer Maestro — Proxy

Proxy is the central Xremote service, access switch and web control surface for the **Behringer X32**
/ **Midas M32** family. It lives in the same repository as Flows and reuses
its OSC codec, X32 identity/discovery code and meter decoder, but runs as a
single binary, with Flows and Mixer as its clients.

![Mixer surface](mixer.png)

```
 X32-Edit ─┐
 Mixing St.─┤   UDP 10023        one /xremote        ┌──────────────┐
 Companion ─┼──────────────▶ mixer-maestro ───────▶ │  X32 / M32   │
 Web UI ────┘   OSC + roles        subscription     └──────────────┘
```

## What it does

- **Proxy** — opens one OSC/UDP connection to the desk and fans the `/xremote`
  stream out to any number of downstream clients. The desk's four-remote limit
  is therefore consumed once, not once per client.
- **Meter switch** — subscribes to the meter banks clients ask for and forwards
  `/meters/N` packets only to the endpoints that requested that bank.
- **Permission switch** — every UDP endpoint and web session gets a role:
  `viewer`, `operator` or `admin`. Reads are always allowed; mix moves need
  operator; console settings, scenes, names/routing/FX need admin.
- **Web surface** — live channel/bus/matrix/main/DCA meters and faders, sends,
  routing, scene recall, client management and a raw typed OSC console.
- **Demo desk** — `"desk": "demo"` runs a synthetic console so the UI and policy
  can be tested without hardware.

## Quick start (demo, no console)

```bash
bun install
cp mixer-maestro.example.json mixer-maestro.config.json
# edit mixer-maestro.config.json: "desk": "demo", and change the tokens
bun run build:all
./dist-bin/mixer-maestro
```

- Mixer: <http://localhost:8091/>
- Proxy API: <http://localhost:8091/proxy/api/health>
- Flows: <http://localhost:8091/flows/>
- Sign in with the admin token from the config file.

For UI development, run `bun run dev` in one terminal and
`bun run dev:web` in another, then use <http://localhost:5173/mixer.html>.

The demo answers `/xinfo`, streams meters, mirrors ~750 parameters and echoes
writes, so every screen is usable offline.

## Quick start (real desk)

1. Put the proxy machine on the same network as the desk and allow UDP `10023`
   to the console. The proxy also listens on `10023` by default; that is
   intentional and not a conflict. UDP ports are scoped to an IP address, so the
   proxy is `proxy-ip:10023` while the console stays `desk-ip:10023`. The proxy's
   outbound desk connection uses an ephemeral local port. Change `oscPort` only
   when another process on the proxy host already owns `10023` (for example an
   X32 emulator running on the same machine).
2. Edit `mixer-maestro.config.json`:

   ```json
   {
     "desk": "192.168.1.100:10023",
     "webPort": 8091,
     "oscPort": 10023,
     "users": [
       { "name": "admin", "role": "admin", "token": "a-long-random-token" },
       { "name": "foh", "role": "operator", "token": "another-long-token" },
       { "name": "wall", "role": "viewer", "token": "a-third-long-token" }
     ],
     "acl": [
       { "cidr": "192.168.1.0/24", "role": "operator", "label": "studio LAN" }
     ]
   }
   ```

3. Build and run:

   ```bash
   bun run build:all
   ./dist-bin/mixer-maestro
   ```

   Or run `bun run dev` + `bun run dev:web` and open
   <http://localhost:5173/mixer.html>.

4. Point controllers (X32-Edit, Mixing Station, Companion, QLab, …) at the
   **proxy machine's IP**, UDP `10023`. They speak ordinary Xremote; nothing
   needs to know the proxy exists.

### Third-party X32 clients

The downstream listener is a normal X32 OSC endpoint. Supported client patterns:

| Client family | Subscription | Notes |
| --- | --- | --- |
| Mixing Station | `/xremote` + periodic sync reads | RTA via meter banks |
| X32-Mix / X32-Edit | `/subscribe`, `/formatsubscribe` | Polling replies are fanned out |
| Meter clients | `/meters/N`, `/batchsubscribe` + `/renew` | Banks `0`–`15` |
| X-LIVE apps | `/-prefs/card/*`, `/-urec/*` | Needs `admin` |

The client's source address decides its role. Because these apps cannot send
`/mixer-maestro/login`, give them an ACL rule:

```json
"acl": [
  { "cidr": "192.168.1.0/24", "role": "operator", "label": "controllers" }
]
```

`viewer` can read every parameter and receive meters but cannot write. Use
`operator` for the live mixing surface and `admin` for names, routing, scenes and
X-LIVE transport. A connected endpoint can also be pinned temporarily from
**Clients & access**.

The proxy answers `/xinfo` from its cached identity, advertises the address the
client can reach, and appends `(Proxy)` to the console name. Broadcast discovery
can therefore list both the real console and the proxy; choose the proxy entry.
Broadcasts do not cross VLANs, VPN/WireGuard links or container bridges, so on a
remote or container network add the proxy IP manually. The proxy owns the
console's Xremote subscription, so do not point the app at the console directly
if you expect policy, history or I/O usage.

## Roles and policy

| Role | Read / query | Mix: faders, mutes, pans, sends, DCA assign | Names, colours, routing, preamp, FX, inserts, scenes, actions |
| --- | --- | --- | --- |
| `viewer` | yes | no | no |
| `operator` | yes | yes | no |
| `admin` | yes | yes | yes |

The classifier is intentionally conservative:

- A message with arguments is a write. A message with no arguments is a query
  unless its last path segment is an action verb (`inc`, `dec`, `save`, `load`,
  `recall`, `store`, `panic`, `tap`, …).
- Mix writes are paths under `/ch/NN/mix/`, `/ch/NN/grp/`, `/bus/NN/mix/`,
  `/mtx/NN/mix/`, `/main/{st,m}/mix/`, `/dca/N/{fader,on,pan}`. Everything else
  that writes is admin.
- Web clients are authenticated with a user token, then a signed session cookie.
  UDP endpoints are assigned by ACL CIDR, with the default role as fallback.
- Embedded deployments can exchange a signed Service Maestro assertion for a
  short-lived session cookie at `POST /proxy/api/session/assertion`, or send it
  directly as `X-Mixer-Maestro-Assertion`. The assertion carries per-app grants
  for `main`, `flows`, `mixer`, `proxy` and `surfaces`.
- Cross-origin iframe embedding requires the Service Maestro origin in
  `frameAncestors` (or `MIXER_MAESTRO_FRAME_ANCESTORS`). When set, Mixer Maestro
  emits a CSP `frame-ancestors` allow-list (including `'self'`) and omits
  `X-Frame-Options`. Keeping `'self'` allows the Mixer's embedded Flows view to
  load with Mixer Maestro itself framed by Service Maestro.

### Giving a UDP endpoint a token

IP rules are the normal mechanism, but a controller can also authenticate over
OSC. This is useful when several clients share one NAT address or when a handheld
should get a different role than the default:

```text
/mixer-maestro/login "a-long-random-token"
```

The proxy replies `/mixer-maestro/role <role> <label>`. Related local commands:

| Address | Meaning |
| --- | --- |
| `/mixer-maestro/login <token>` | Elevate this UDP endpoint |
| `/mixer-maestro/logout` | Drop back to the ACL/default role |
| `/mixer-maestro/whoami` | Return role and label |
| `/mixer-maestro/role` | Return role and label |
| `/mixer-maestro/error <text>` | Sent by the proxy when a write is denied or a query times out |

These addresses are never forwarded to the desk.

### Runtime overrides

Admins can pin a connected endpoint to a role on **Clients & access**. Overrides
are in memory and survive a client reconnect, but not a proxy restart. Put
permanent policy in `acl`.

## Web API

All routes are under `/proxy/api` and require the session cookie (or a
`Authorization: Bearer <token>` header) except login/health.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/session` | `{ token }` → user + role, sets the cookie |
| `GET` | `/session` | Current user |
| `DELETE` | `/session` | Sign out |
| `GET` | `/status` | Desk status, parameter count, refresh progress |
| `GET` | `/params?prefix=/ch/01` | Mirrored parameters |
| `POST` | `/osc` | `{ address, args, query?, timeoutMs? }` |
| `POST` | `/refresh` | Admin: re-read the full snapshot |
| `GET` | `/desks` | Admin: previous desks, auto-connect flags, retry state |
| `PATCH` | `/desks` | Admin: `{ host, port, autoConnect }` |
| `DELETE` | `/desks?host=…&port=…` | Admin: remove a remembered desk |
| `GET` | `/clients` | Admin: UDP clients + policy |
| `PATCH` | `/clients` | Admin: `{ id, role }` (`role: null` clears) |
| `DELETE` | `/clients?id=…` | Admin: forget an endpoint |
| `GET` | `/policy` | Admin: default role, ACL, users |
| `POST` | `/reconnect` | Admin: `{ mode: "live"\|"demo", host?, port? }` |
| `POST` | `/scan` | Admin: broadcast `/xinfo` and list consoles |
| `GET` | `/health` | Public status summary |

Arguments keep their OSC type:

```json
{
  "address": "/ch/01/mix/fader",
  "args": [{ "type": "f", "value": 0.65 }]
}
```

`query: true` requires zero arguments and only works on read paths.

The WebSocket at `/proxy/osc` is a **binary OSC transport**, compatible with
standard OSC clients. Connect with the session cookie, a bearer token, or a
`?token=...` query parameter, then send and receive binary OSC packets. It uses
the same roles, subscriptions, meter pools and `/xremote` fan-out as UDP.

The WebSocket at `/proxy/ws` carries `hello`, `status`, `params`, `meters`,
`clients` and `error` frames. Parameter and meter updates are coalesced
server-side (~50 ms and ~40 ms) before fan-out.

## Configuration

`mixer-maestro.config.json` is a single JSON object. Copy
`mixer-maestro.example.json` to start. Environment variables override the
common fields.

| Key | Default | Meaning |
| --- | --- | --- |
| `webHost` / `webPort` | `0.0.0.0` / `8091` | Web/API listener |
| `oscHost` / `oscPort` | `0.0.0.0` / `10023` | Primary listener for downstream OSC clients (X-Air `10024`, WING `2223`) |
| `oscListeners` | `[]` | Optional host[:port] list; use for dual IPv4/IPv6 or multiple interfaces |
| `advertiseHost` | auto | IP written into `/xinfo` and `/status`; empty uses the route source |
| `advertiseName` | console + `(Proxy)` | Display name advertised to controllers |
| `advertiseModel` | console model | Model string in `/xinfo` |
| `mixer` | `x32` | Console family: `x32`, `xair`, `wing` or `sq` (experimental) |
| `desk` | — | Initial `host:port`, or `"demo"`; port defaults per mixer family |
| `deskHistory` | `[]` | Runtime-managed remembered desks and auto-connect flags |
| `demo` | `false` | Same as `"desk": "demo"` |
| `defaultRole` | `viewer` | Role for endpoints with no ACL match |
| `acl` | `[]` | `{ cidr, role, label? }[]`, first match wins |
| `users` | `[]` | `{ name, role, token }[]`; a token is generated if empty |
| `sessionTtlHours` | `12` | Web session lifetime |
| `sessionSecret` | random | HMAC key; set it to keep sessions across restarts |
| `serviceMaestroSecret` | empty | Shared HS256 secret for signed Service Maestro assertions; empty disables them |
| `frameAncestors` | `[]` | Additional origins allowed to embed Mixer Maestro, e.g. `["https://service-maestro.example"]`; same-origin is always allowed |
| `clientTtlSeconds` | `60` | Forget idle UDP/Web OSC clients after this |
| `maxUdpClients` | `64` | Safety cap for the endpoint registry |
| `meterBanks` | `[2,4,9]` | Meter banks subscribed at startup |
| `wled` | disabled | WLED meter output; see [wled.md](wled.md) |
| `meterIntervalMs` | `7000` | Meter re-subscribe interval |
| `xremoteIntervalMs` | `1500` | `/xremote` keepalive interval |
| `snapshotOnStart` | `true` | Read the full parameter set after connecting |
| `refreshIntervalSeconds` | `0` | Optional periodic full re-read |
| `logLevel` | `info` | `debug`, `info`, `warn`, `error` |

Environment variables: `MIXER_MAESTRO_CONFIG`, `MIXER_MAESTRO_WEB_HOST`,
`MIXER_MAESTRO_WEB_PORT`, `MIXER_MAESTRO_OSC_HOST`, `MIXER_MAESTRO_OSC_PORT`,
`MIXER_MAESTRO_DESK`, `MIXER_MAESTRO_DEMO=1`, `MIXER_MAESTRO_ADMIN_TOKEN`,
`MIXER_MAESTRO_SESSION_SECRET`, `MIXER_MAESTRO_DEFAULT_ROLE`,
`MIXER_MAESTRO_LOG_LEVEL`, and `MIXER_MAESTRO_FRAME_ANCESTORS` (CSP
`frame-ancestors` for embedding). The older `XREMOTE_*` names are still
accepted.

If no user is configured, a random admin token is printed once at startup and
**not written to disk**. Set `users` or `MIXER_MAESTRO_ADMIN_TOKEN` for repeatable
access.

## Operational notes

- **One subscription**: the proxy sends `/xremote` to the desk every 1.5 s and
  re-subscribes meters every 7 s. Do not also run X32-Edit in Xremote mode from
  the same machine if you are close to the console's four-connection limit; the
  proxy does not stop other apps from subscribing directly.
- **Meters are subscriptions**: `/meters` or `/meters/N` from a client is
  intercepted, the bank is added to the proxy's subscription set, and only that
  client receives the resulting `/meters/N` packets. Banks `0`–`15` are accepted;
  a bare `/meters` means bank `0`.
- **Show dump**: `/showdump` returns a burst of legacy bare `node` lines under
  `/-show/`. The proxy collects the burst and forwards it to the requesting
  client; it does not wait for a single matching `/showdump` reply.
- **Write fan-out**: the X32 does not echo a write back to the socket that sent
  it, so single-value parameter writes are mirrored into the store and fanned
  out immediately. Web Mixer and UDP controllers stay in step without waiting
  for an echo. Action commands (scene load, save, transport) are not mirrored.
- **Meter subscribers**: a client that subscribes to `/meters` is also marked as
  a parameter subscriber. Mixing Station on some platforms streams meters
  without sending `/xremote`, and still needs fader/mute updates. Meter banks
  are reference-counted across clients (plus the configured UI banks) and are
  released when no client needs them, so the desk is not asked to stream
  unused banks forever.
- **Verbatim reads**: third-party reads return the desk's OSC message unchanged,
  including NaN floats for unused FX parameters. The UI/store still omits
  values it cannot represent.
- **Node queries**: `/node` with a path (or `/node/<path>`) is a read-only text
  query. The proxy serializes them so replies cannot be mismatched, and forwards
  the console's legacy bare `node` reply address unchanged. Mixing Station uses
  this heavily while its sync percentage climbs.
- **Listeners**: `oscListeners` can bind several IPv4/IPv6 addresses. Replies
  use the socket that received the request, and advertised addresses prefer the
  listener's concrete bind address. `[::]:10023` is dual-stack where the host
  permits it.
- **Client timeout**: UDP and Web OSC clients expire after `clientTtlSeconds`
  (default 60) and their meter banks are released.
- **Discovery**: `/xinfo` is answered from the cached desk identity, not with a
  new desk query. The first payload field is the proxy address that routes to
  the requesting client, and the name ends in `(Proxy)` so it is distinct from
  the console's own broadcast reply. `/status` is fetched from the desk and its
  address/name fields are rewritten the same way. `advertiseHost`,
  `advertiseName` and `advertiseModel` override the automatic values.
- **Snapshot replay**: a client that sends `/xremote` is sent the cached
  parameters as bundles, then live changes. New clients catch up immediately
  instead of waiting for the next desk change. Cached reads are answered
  directly from the store, so a controller sync does not serialize through the
  desk.
- **Transient client errors**: an ICMP port-unreachable caused by a discovery
  socket closing early is ignored; it never marks the desk link as failed.
- **Batch and polling subscriptions**: `/batchsubscribe`, `/formatsubscribe`,
  `/subscribe`, `/renew` and `/unsubscribe` are forwarded to the desk and treated
  as read-side operations, so every role may use them. Meter paths named in
  `/batchsubscribe` or `/formatsubscribe` are routed to that client, and
  `/renew` extends the desk-side batch subscription. Clients are marked as
  Xremote subscribers so the normal fan-out reaches them.
- **Timeouts**: reads wait up to 1.2 s. A timeout returns
  `/mixer-maestro/error` to a UDP client or a `503` to the API.
- **Reconnects**: a dropped desk is retried with exponential backoff
  (1 s, 2 s, 4 s, 8 s, 16 s, then 30 s maximum). The Proxy page shows the attempt
  number and a live countdown. Health checks query `/xinfo` every 10 s and
  reconnect after three failures.
- **Desk history**: every successful live connection is remembered. The Proxy
  page lists previous desks with an exclusive **Auto** flag. Only the checked
  desk is restored at startup; a connection that drops is retried even when
  auto-connect is off. Desk history is persisted in the config file.
- **Scene paths** use `/-snap/000/name` … `/-snap/099/name` and
  `/-snap/load` / `/-snap/store` with a zero-based scene index.
- **Deployment**: put the web port behind TLS if it is reachable outside the
  show network. UDP OSC has no encryption; use a dedicated VLAN/firewall.
  `mixer-maestro.config.json` holds bearer tokens, so keep it readable only by the
  proxy user (`chmod 600`) and never commit a real config.
- **One binary, one public port**: Proxy serves the main menu, Flows, Mixer,
  Proxy and Surfaces on `webPort` (default 8091). Flows runs in-process, with no
  internal 8090 listener. In development, Vite serves the pages on 5173.

## Development

```bash
bun run dev             # Flows + Proxy
bun run dev:web         # Vite for both pages
bun test                # all tests, including Proxy policy/auth/API
npx tsc -b              # typecheck all apps
npx oxlint              # lint
bun run build           # builds index.html and mixer.html
```

Key files:

- `apps/proxy/server/policy.ts` — role classification (pure, tested)
- `apps/proxy/server/proxy.ts` — UDP fan-out, client registry, refresh
- `server/xremote/desk.ts` — one console connection
- `server/xremote/demo.ts` — synthetic desk
- `server/xremote/index.ts` — HTTP/WS server
- `shared/xremote.ts` — shared types, parameter helpers
- `src/xremote/` — React UI
