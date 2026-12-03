# Building and packaging

Both apps ship as **one Bun-compiled single binary** with both web UIs
embedded. The entry point is `server/all.ts`:

- 8090 — x32-flows bridge + signal-flow UI
- 8091 — xremote-switch proxy, API and control UI

The binary is the default artifact for containers and packages.

## Current build

```bash
bun install
bun run build:all
./dist-bin/x32-flows
```

`build:all`:

1. runs `tsc -b` and the Vite build,
2. embeds every `dist/` asset as base64 in
   `server/xremote/embedded-assets.generated.ts` for the xremote UI,
3. compiles `server/all.ts` with `bun build --compile`;
   Bun bundles the x32-flows HTML/React entry directly.

The result is a self-contained executable. External files are only the JSON
config and the optional surface/data files. Verified locally with Bun 1.4.5:

- both UIs, both WebSockets, the x32-flows API and the xremote API work from
  the compiled binary,
- embedded `/assets/...` files are served without `dist/`,
- all 98 tests pass under `bun test`,
- Linux x64, Windows x64 and macOS arm64 targets compile,
- the combined image and `.deb`/`.rpm` packages build.

For a deliberately xremote-only artifact:

```bash
bun run build
bun scripts/build-binary.mjs
# dist-bin/xremote-switch
```

Cross-target compile (combined):

```bash
BUN_TARGET=bun-linux-x64    bun run build:all
BUN_TARGET=bun-linux-arm64  bun run build:all
BUN_TARGET=bun-darwin-x64   bun run build:all
BUN_TARGET=bun-darwin-arm64 bun run build:all
BUN_TARGET=bun-windows-x64  bun run build:all
```

Release builds must inject a version into the binary and record checksums.

## Containers (Docker / Podman / Incus)

`Dockerfile.xremote` is a multi-stage build:

- `oven/bun` builds the frontend and the single binary,
- `debian:bookworm-slim` is the runtime, with `libasound2` present for the
  upcoming ALSA transport.

```bash
docker build -f Dockerfile.xremote -t xremote-switch:local .
docker run --rm --network host \
  -v "$PWD/xremote.config.json:/etc/xremote-switch/config.json:ro" \
  -e XREMOTE_CONFIG=/etc/xremote-switch/config.json \
  xremote-switch:local
# x32-flows  http://host:8090/
# xremote     http://host:8091/
```

`compose.xremote.yml` is a demo-first example.

**Networking:** host networking is strongly recommended. RTP-MIDI uses mDNS and
per-session UDP ports (typically 5004–5100). With bridge networking you must
publish the ports and use static device IPs; mDNS discovery may not work.

**USB/ALSA:** a container needs `/dev/snd` and the host audio group:

```bash
docker run --device /dev/snd --group-add audio ...
```

This is fragile across Docker/Podman/Incus. RTP-MIDI is the portable container
transport; local USB is better on a host install or a system container with
explicit device passthrough. Incus system containers need a `unix-char`/USB
device entry and bridged networking for mDNS.

Build multi-arch images with Buildx (`linux/amd64`, `linux/arm64`). The binary
is glibc-linked; do not switch the runtime to Alpine/musl unless a musl target
is added to the build matrix.

## Debian and RHEL packages

`packaging/nfpm.yaml` builds both formats from the compiled binary, systemd
unit, sysusers/tmpfiles entries and docs:

```bash
VERSION=0.1.0 ARCH=amd64 \
  nfpm package -f packaging/nfpm.yaml -p deb -t dist-pkg
VERSION=0.1.0 ARCH=amd64 \
  nfpm package -f packaging/nfpm.yaml -p rpm -t dist-pkg
```

Installed layout:

| Path | Purpose |
| --- | --- |
| `/usr/bin/xremote-switch` | binary |
| `/etc/xremote-switch/config.json` | packaged demo config (conffile) |
| `/etc/xremote-switch/config.example.json` | full example |
| `/var/lib/xremote-switch` | writable data |
| `/usr/lib/systemd/system/xremote-switch.service` | unit |
| `/usr/lib/sysusers.d/...` | service user |
| `/usr/lib/tmpfiles.d/...` | directories |

The service runs as `xremote-switch`, supplementary group `audio`, with
`ProtectSystem=strict` and journald logging. It is not enabled automatically.

For RTP-only installs the ALSA dependency is unnecessary; split the package
dependencies when the USB transport is finalized.

## Windows and macOS

Planned artifacts:

- **Windows:** portable zip + MSI (WiX or Inno Setup), optional Windows service
  wrapper (WinSW), config under `%ProgramData%\xremote-switch`, firewall rules
  for TCP 8091 / UDP 10023 / RTP range.
- **macOS:** `.pkg` with a LaunchDaemon, config under
  `/usr/local/etc/xremote-switch`, logs to unified logging, signed and
  notarized. Ship arm64 and x64 builds (or a lipo-combined universal binary).

### MIDI on non-Linux hosts

There is no ALSA on Windows/macOS. The transport plan is:

- **RTP-MIDI everywhere** — pure TypeScript over UDP, no native addon. Both
  X-TOUCH models support it, so Windows/macOS are fully usable over Ethernet.
- **USB MIDI** — platform adapters implemented with Bun FFI rather than a
  native Node addon:
  - Windows: `winmm.dll` MIDI input/output.
  - macOS: CoreMIDI framework.
  - Linux: ALSA sequencer (`libasound`), which also consumes `rtpmidid` ports.
- **No RtMidi/`@julusian/midi` in the shipped binary.** Native `.node` modules
  complicate cross-compilation and single-binary packaging.

## Release matrix and CI

Suggested matrix:

| Target | Runner | Artifacts |
| --- | --- | --- |
| linux x64/arm64 | Ubuntu | binaries, .deb, .rpm, OCI images |
| windows x64 | Windows | zip, MSI/EXE |
| darwin arm64/x64 | macOS | pkg/dmg |

Every job should smoke-test the compiled binary:

1. start in demo mode,
2. `GET /xremote/health`,
3. login and open the WebSocket,
4. send one UDP `/xinfo` to the demo proxy.

Then publish checksums, an SBOM, signatures (GPG for packages, cosign for OCI),
and container images tagged by version and commit.

## Notes

- `server/xremote/embedded-assets.generated.ts` is generated; regenerate it
  whenever the UI changes (`bun run embed:xremote`).
- `dist-bin/` and `dist-pkg/` are build outputs and are ignored.
- The generated base64 asset module adds roughly 0.6 MiB; the Bun runtime is the
  dominant part of the ~105 MiB uncompressed binary.
- Keep config and tokens outside the binary; they are site-specific secrets.
