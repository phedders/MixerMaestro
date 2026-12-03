# Connecting x32-flows through xremote-switch

`xremote-switch` is the single owner of the console connection. The flow app can
now use that connection instead of opening its own OSC socket to the desk.

## Why

- The desk sees one proxy connection, not one per UI, surface or integration.
- The switch already mirrors the parameter set the flow graph needs
  (`planAddresses()` plus output and scene parameters).
- The switch handles reconnects, the `/xremote` keepalive, access policy and
  meter fan-out.
- The flow app stays read-only. The switch still decides what a downstream
  client may read.

## How it works

The flow bridge connects to the switch's **OSC UDP listener**, not its HTTP API:

1. Ask the switch's public health endpoint (`/xremote/api/health`) whether the
   desk is ready.
2. Open the normal X32 OSC client against the switch's `oscPort`
   (default `10023`).
3. Send `/xinfo` and `/xremote`, exactly as it would to a desk.
4. The switch replays its cached parameter store on `/xremote`. The bridge
   collects that snapshot and only queries parameters that are still missing.
5. Meter subscriptions (`/meters/2`, `/meters/4`, `/meters/9`) are forwarded by
   the switch and fanned back out like any other downstream client.

No token is needed for this path. A UDP client gets the switch's normal role
(`viewer` by default, which can read everything) and can never write.

If the switch is in demo mode, the flow app shows the switch's demo desk. The
separate **Demo** button still builds the flow app's own local demo, independent
of the switch.

## GUI

The connection bar now has a **Direct / Switch** source selector rather than a
one-shot "Use Switch" button. The source is part of the connection choice, so it
should be visible before and after connecting.

- **Direct** keeps the original desk IP input and network scan.
- **Switch** replaces the IP field with the switch's live state:
  - green `Ready · N params` when the switch is connected;
  - amber while the switch is connecting to the desk;
  - grey/red when the switch is not running or errored;
  - an **Open** link to the switch UI.
- The `Switch` option and the **Connect via switch** button get a subtle glow
  only when the switch reports `ready`.
- The host input and **Scan** button are hidden in Switch mode. The switch owns
  desk selection; scanning from the flow app would bypass it.
- Once connected, a `via switch` chip appears next to the console name. The
  footer also says `via xremote-switch`.
- If the switch goes away while connected, a red banner says the link is lost.
  When the switch returns, the flow client's `/xremote` keepalive creates a new
  subscription automatically and the view resumes.

The glow is deliberately an affordance, not an automatic switch. Choosing
Switch is an explicit action; we do not silently move an active direct
connection through the proxy.

## Configuration

The flow bridge reads the same `XREMOTE_CONFIG` file as the switch when present,
so `webPort` and `oscPort` normally need no extra setup. Overrides:

| Variable | Purpose | Default |
| --- | --- | --- |
| `XREMOTE_CONFIG` | Switch JSON config; used for `webPort`/`oscPort` | — |
| `XREMOTE_URL` | Switch HTTP base URL | `http://127.0.0.1:<webPort>` |
| `XREMOTE_HOST` | Switch host for UDP | `127.0.0.1`, or a non-wildcard `oscHost` |
| `XREMOTE_WEB_PORT` | Switch HTTP port | config `webPort`, else `8091` |
| `XREMOTE_OSC_PORT` | Switch OSC UDP port | config `oscPort`, else `10023` |

For a switch on another machine:

```bash
XREMOTE_URL=http://10.0.0.5:8091 \
XREMOTE_HOST=10.0.0.5 \
XREMOTE_OSC_PORT=10023 \
bun server/index.ts
```

## Limits

- The switch must be running and its desk link must be `ready`.
- The bridge's read path is the switch's UDP proxy, not the authenticated HTTP
  API. That is intentional: it works for any number of local read-only apps and
  needs no session cookie.
- Scene import remains a local file operation; it does not use the switch.
- The switch's ACL/default role still applies. A policy that denies reads would
  also deny the flow app, but the built-in roles always allow reads.
