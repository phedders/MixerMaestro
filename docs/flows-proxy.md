# Connecting Flows through Proxy

Proxy is the single owner of the console connection. The Flows app can
now use that connection instead of opening its own OSC socket to the desk.

## Why

- The desk sees one proxy connection, not one per UI, surface or integration.
- The Proxy already mirrors the parameter set the flow graph needs
  (`planAddresses()` plus output and scene parameters).
- The Proxy handles reconnects, the `/xremote` keepalive, access policy and
  meter fan-out.
- The flow app stays read-only. The Proxy still decides what a downstream
  client may read.

## How it works

The flow bridge connects to Proxy's **OSC UDP listener**, not its HTTP API:

1. Ask Proxy's public health endpoint (`/proxy/api/health`) whether the
   desk is ready.
2. Open the normal X32 OSC client against Proxy's `oscPort`
   (default `10023`).
3. Send `/xinfo` and `/xremote`, exactly as it would to a desk.
4. The Proxy replays its cached parameter store on `/xremote`. The bridge
   collects that snapshot and only queries parameters that are still missing.
5. Meter subscriptions (`/meters/2`, `/meters/4`, `/meters/9`) are forwarded by
   Proxy and fanned back out like any other downstream client.

No token is needed for this path. A UDP client gets Proxy's normal role
(`viewer` by default, which can read everything) and can never write.

If Proxy is in demo mode, the flow app shows Proxy's demo desk. The
separate **Demo** button still builds the flow app's own local demo, independent
of Proxy.

## GUI

The connection bar now has a **Direct / Switch** source selector rather than a
one-shot "Use Switch" button. The source is part of the connection choice, so it
should be visible before and after connecting.

- **Direct** keeps the original desk IP input and network scan.
- **Switch** replaces the IP field with Proxy's live state:
  - green `Ready · N params` when Proxy is connected;
  - amber while Proxy is connecting to the desk;
  - grey/red when Proxy is not running or errored;
  - an **Open** link to Proxy UI.
- The `Switch` option and the **Connect via Proxy** button get a subtle glow
  only when Proxy reports `ready`.
- The host input and **Scan** button are hidden in Switch mode. The Proxy owns
  desk selection; scanning from the flow app would bypass it.
- Once connected, a `via Proxy` chip appears next to the console name. The
  footer also says `via Proxy`.
- If Proxy goes away while connected, a red banner says the link is lost.
  When Proxy returns, the flow client's `/xremote` keepalive creates a new
  subscription automatically and the view resumes.

The glow is deliberately an affordance, not an automatic Proxy. Choosing
Switch is an explicit action; we do not silently move an active direct
connection through the proxy.

## Configuration

The flow bridge reads the same `MIXER_MAESTRO_CONFIG` file as Proxy when present,
so `webPort` and `oscPort` normally need no extra setup. Overrides:

| Variable | Purpose | Default |
| --- | --- | --- |
| `MIXER_MAESTRO_CONFIG` | Proxy JSON config; used for `webPort`/`oscPort` | — |
| `MIXER_MAESTRO_PROXY_URL` | Proxy HTTP base URL | `http://127.0.0.1:<webPort>` |
| `MIXER_MAESTRO_PROXY_HOST` | Proxy host for UDP | `127.0.0.1`, or a non-wildcard `oscHost` |
| `MIXER_MAESTRO_PROXY_WEB_PORT` | Proxy HTTP port | config `webPort`, else `8091` |
| `MIXER_MAESTRO_PROXY_OSC_PORT` | Proxy OSC UDP port | config `oscPort`, else `10023` |

The legacy `XREMOTE_URL`, `XREMOTE_HOST`, `XREMOTE_WEB_PORT` and
`XREMOTE_OSC_PORT` names are still accepted.

For a Proxy on another machine:

```bash
MIXER_MAESTRO_PROXY_URL=http://10.0.0.5:8091 \
MIXER_MAESTRO_PROXY_HOST=10.0.0.5 \
MIXER_MAESTRO_PROXY_OSC_PORT=10023 \
bun run start:flows
```

## Limits

- The Proxy must be running and its desk link must be `ready`.
- The bridge's read path is Proxy's UDP proxy, not the authenticated HTTP
  API. That is intentional: it works for any number of local read-only apps and
  needs no session cookie.
- Scene import remains a local file operation; it does not use Proxy.
- The Proxy's ACL/default role still applies. A policy that denies reads would
  also deny the flow app, but the built-in roles always allow reads.
