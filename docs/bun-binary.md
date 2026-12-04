# Single Bun binary

Mixer Maestro runs Flows and Proxy in one compiled Bun executable:

| Path | App |
| --- | --- |
| `/` | Main menu, settings and users |
| `/flows` | Flows UI/API |
| `/mixer` | Mixer UI |
| `/proxy` | Proxy admin/status |
| `/surfaces` | Surfaces status |

## Build

```bash
bun install
bun run build:all
./dist-bin/mixer-maestro
```

`build:all` runs the TypeScript/Vite build, regenerates the embedded Mixer asset
map, and compiles `server/all.ts`. Flows is bundled by Bun from `index.html`;
the Mixer page comes from `apps/proxy/server/embedded-assets.generated.ts`.

The combined binary is about 107 MB. OpenWrt targets use Bun's musl builds
(`bun-linux-x64-musl`, `bun-linux-arm64-musl`) and need `libstdcpp6` on the
router; see [openwrt.md](openwrt.md).

## Run

```bash
./dist-bin/mixer-maestro
```

Environment:

- `FLOWS_PORT` — standalone `apps/flows/server.ts` development server only;
  the combined binary serves Flows in-process.
- `X32_HOST` / `X32_PORT` — auto-connect Flows to a desk.
- `MIXER_MAESTRO_CONFIG` — Proxy config (default `mixer-maestro.config.json`).
  Without one, Proxy starts in demo mode.
- `MIXER_MAESTRO_PROXY_URL` / `MIXER_MAESTRO_PROXY_OSC_PORT` — where Flows
  finds Proxy.

The Flows UI's **Proxy** connection source uses Proxy's UDP endpoint, so the
desk still has one connection owner. See
[flows-proxy.md](flows-proxy.md).

## Development

```bash
bun run dev        # combined Proxy + in-process Flows
bun run dev:web    # Vite for both pages on 5173
bun run dev:proxy  # Proxy only
```

## Tests

```bash
bun test
```

The Node `node:test` API used by the suites is supported by Bun.
