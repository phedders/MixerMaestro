# Single Bun binary

The signal-flow app and the xremote-switch proxy now run from one compiled Bun
executable, on two ports:

| Port | App |
| --- | --- |
| 8090 | x32-flows bridge + signal-flow UI |
| 8091 | xremote-switch proxy + web UI |

## Build

```bash
bun install
bun run build:all
```

`build:all` runs the TypeScript/Vite build, regenerates xremote's embedded asset
map, and compiles `server/all.ts` into `dist-bin/x32-flows`.

The binary embeds both frontends. The x32-flows page is bundled by Bun from
`index.html`; xremote's page comes from its generated embedded asset map. The
current combined binary is about 107 MB.

## Run

```bash
./dist-bin/x32-flows
```

Environment:

- `BRIDGE_PORT` overrides the flow app port (default `8090`).
- `X32_HOST` / `X32_PORT` auto-connect the flow app.
- `XREMOTE_CONFIG` points at the xremote config (default `xremote.config.json`).
  Without one, xremote starts in demo mode.
- The flow UI's **Switch** connection source uses the switch's UDP proxy so the
  desk still has one connection owner. See
  [switch-connection.md](switch-connection.md) for the status/glow behaviour and
  the `XREMOTE_URL` / `XREMOTE_OSC_PORT` overrides.

## Development

```bash
bun run dev        # both ports, Bun HTML dev server + HMR for the flow UI
bun run dev:bridge # flow app only

bun run build:binary  # xremote-only binary (legacy xremote target)
```

The legacy Vite path (`bun run dev:xremote`) and the xremote Node server are
kept intact for the in-progress xremote work. They are not used by the compiled
binary.

## Tests

```bash
bun run test
```

The signal-flow tests run under `bun test` (which supports the `node:test` API
used here).
