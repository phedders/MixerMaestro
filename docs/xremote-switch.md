# xremote-switch

An Xremote proxy, access switch and web control surface for the **Behringer X32**
/ **Midas M32** family. It lives in the same repository as `x32-flows` and reuses
its OSC codec, X32 identity/discovery code and meter decoder, but runs as a
separate process with its own page so the signal-flow tool stays read-only.

![xremote-switch mixer, demo desk](xremote-switch.png)

```
 X32-Edit ─┐
 Mixing St.─┤   UDP 10023        one /xremote        ┌──────────────┐
 Companion ─┼──────────────▶ xremote-switch ───────▶ │  X32 / M32   │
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
cd x32-flows
npm install
cp xremote.config.example.json xremote.config.json
# edit xremote.config.json: "desk": "demo", and change the tokens
npm run dev:xremote
```

- UI: <http://localhost:5173/xremote.html>
- Proxy API: <http://localhost:8091/xremote/api/health>
- Sign in with the admin token from the config file.

The demo answers `/xinfo`, streams meters, mirrors ~750 parameters and echoes
writes, so every screen is usable offline.

## Quick start (real desk)

1. Put the proxy machine on the same network as the desk and allow UDP `10023`
   to the console. The proxy needs one free local UDP port as well (also `10023`
   by default; change `oscPort` if the desk is on the same host).
2. Edit `xremote.config.json`:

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
   npm run build
   npm run start:xremote
   ```

   Or keep the dev server running: `npm run dev:xremote` and open
   <http://localhost:5173/xremote.html>.

4. Point controllers (X32-Edit, Mixing Station, Companion, QLab, …) at the
   **proxy machine's IP**, UDP `10023`. They speak ordinary Xremote; nothing
   needs to know the proxy exists.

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

### Giving a UDP endpoint a token

IP rules are the normal mechanism, but a controller can also authenticate over
OSC. This is useful when several clients share one NAT address or when a handheld
should get a different role than the default:

```text
/xremote-switch/login "a-long-random-token"
```

The proxy replies `/xremote-switch/role <role> <label>`. Related local commands:

| Address | Meaning |
| --- | --- |
| `/xremote-switch/login <token>` | Elevate this UDP endpoint |
| `/xremote-switch/logout` | Drop back to the ACL/default role |
| `/xremote-switch/whoami` | Return role and label |
| `/xremote-switch/role` | Return role and label |
| `/xremote-switch/error <text>` | Sent by the proxy when a write is denied or a query times out |

These addresses are never forwarded to the desk.

### Runtime overrides

Admins can pin a connected endpoint to a role on **Clients & access**. Overrides
are in memory and survive a client reconnect, but not a proxy restart. Put
permanent policy in `acl`.

## Web API

All routes are under `/xremote/api` and require the session cookie (or a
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

The WebSocket at `/xremote/ws` carries `hello`, `status`, `params`, `meters`,
`clients` and `error` frames. Parameter and meter updates are coalesced
server-side (~50 ms and ~40 ms) before fan-out.

## Configuration

`xremote.config.json` is a single JSON object. Copy
`xremote.config.example.json` to start. Environment variables override the
common fields.

| Key | Default | Meaning |
| --- | --- | --- |
| `webHost` / `webPort` | `0.0.0.0` / `8091` | Web/API listener |
| `oscHost` / `oscPort` | `0.0.0.0` / `10023` | Listener for downstream OSC clients |
| `desk` | — | `host:port`, or `"demo"` |
| `demo` | `false` | Same as `"desk": "demo"` |
| `defaultRole` | `viewer` | Role for endpoints with no ACL match |
| `acl` | `[]` | `{ cidr, role, label? }[]`, first match wins |
| `users` | `[]` | `{ name, role, token }[]`; a token is generated if empty |
| `sessionTtlHours` | `12` | Web session lifetime |
| `sessionSecret` | random | HMAC key; set it to keep sessions across restarts |
| `clientTtlSeconds` | `600` | Forget idle UDP endpoints after this |
| `maxUdpClients` | `64` | Safety cap for the endpoint registry |
| `meterBanks` | `[2,4,9]` | Meter banks subscribed at startup |
| `meterIntervalMs` | `7000` | Meter re-subscribe interval |
| `xremoteIntervalMs` | `1500` | `/xremote` keepalive interval |
| `snapshotOnStart` | `true` | Read the full parameter set after connecting |
| `refreshIntervalSeconds` | `0` | Optional periodic full re-read |
| `logLevel` | `info` | `debug`, `info`, `warn`, `error` |

Environment variables: `XREMOTE_CONFIG`, `XREMOTE_WEB_HOST`, `XREMOTE_WEB_PORT`,
`XREMOTE_OSC_HOST`, `XREMOTE_OSC_PORT`, `XREMOTE_DESK`, `XREMOTE_DEMO=1`,
`XREMOTE_ADMIN_TOKEN`, `XREMOTE_SESSION_SECRET`, `XREMOTE_DEFAULT_ROLE`,
`XREMOTE_LOG_LEVEL`.

If no user is configured, a random admin token is printed once at startup and
**not written to disk**. Set `users` or `XREMOTE_ADMIN_TOKEN` for repeatable
access.

## Operational notes

- **One subscription**: the proxy sends `/xremote` to the desk every 1.5 s and
  re-subscribes meters every 7 s. Do not also run X32-Edit in Xremote mode from
  the same machine if you are close to the console's four-connection limit; the
  proxy does not stop other apps from subscribing directly.
- **Meters are subscriptions**: `/meters` from a client is intercepted, the bank
  is added to the proxy's subscription set, and only that client receives the
  resulting `/meters/N` packets. Bank `0` is accepted if a client asks for it.
- **Snapshot replay**: a client that sends `/xremote` is sent the cached
  parameters as bundles, then live changes. New clients catch up immediately
  instead of waiting for the next desk change.
- **Batch subscription**: `/batchsubscribe`, `/subscribe` and `/unsubscribe`
  are forwarded to the desk and treated as read-side operations, so every role
  may use them. They are also marked as an Xremote subscriber so the normal
  fan-out reaches the client.
- **Timeouts**: reads wait up to 1.2 s. A timeout returns
  `/xremote-switch/error` to a UDP client or a `503` to the API.
- **Reconnects**: the proxy retries the desk every 5 s. Health checks query
  `/xinfo` every 10 s and reconnect after three failures.
- **Scene paths** use `/-snap/000/name` … `/-snap/099/name` and
  `/-snap/load` / `/-snap/store` with a zero-based scene index.
- **Deployment**: put the web port behind TLS if it is reachable outside the
  show network. UDP OSC has no encryption; use a dedicated VLAN/firewall.
  `xremote.config.json` holds bearer tokens, so keep it readable only by the
  proxy user (`chmod 600`) and never commit a real config.
- **Two processes**: `xremote-switch` serves its own page at `/` on
  `webPort` (default 8091). The signal-flow app is still started with
  `npm run start` on 8090; the sidebar link points there in a production build.
  In development, Vite serves both pages on 5173.

## Development

```bash
npm run dev:xremote     # proxy on 8091 + Vite on 5173
npm run test            # all tests, including xremote policy/auth/proxy
npx tsc -b              # typecheck both apps
npx oxlint              # lint
npm run build           # builds index.html and xremote.html
```

Key files:

- `server/xremote/policy.ts` — role classification (pure, tested)
- `server/xremote/proxy.ts` — UDP fan-out, client registry, refresh
- `server/xremote/desk.ts` — one console connection
- `server/xremote/demo.ts` — synthetic desk
- `server/xremote/index.ts` — HTTP/WS server
- `shared/xremote.ts` — shared types, parameter helpers
- `src/xremote/` — React UI
