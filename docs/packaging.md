# Building and packaging

All apps ship as **one Bun-compiled single binary** with every web UI embedded. The entry point is `server/all.ts`:

- 8091 — Main menu, Flows, Mixer, Proxy and Surfaces

Flows runs in-process inside Proxy; only the Proxy port is public.

The binary is the default artifact for containers and packages.

## Current build

```bash
bun install
bun run build:all
./dist-bin/mixer-maestro
```

`build:all`:

1. runs `tsc -b` and the Vite build,
2. embeds every `dist/` asset as base64 in
   `apps/proxy/server/embedded-assets.generated.ts` for the Mixer UI,
3. compiles `server/all.ts` with `bun build --compile`;
   Bun bundles the Flows HTML/React entry directly.

The result is a self-contained executable. External files are only the JSON
config and the optional surface/data files. Verified locally with Bun 1.4.5:

- all UIs, both WebSockets, the Flows API and the Proxy API work from the
  compiled binary,
- embedded `/assets/...` files are served without `dist/`,
- all 164 tests pass under `bun test`,
- Linux glibc/musl x64/arm64, Windows x64 and macOS x64/arm64 targets compile,
- the combined image builds with Docker and Podman and serves all apps,
- the combined `.deb` and `.rpm` install and run all apps,
- portable tar.gz/zip archives build for Linux, Windows and macOS.

For a deliberately Proxy-only artifact:

```bash
bun run build
bun scripts/build-binary.mjs
# dist-bin/mixer-maestro-proxy
```

Cross-target compile (combined):

```bash
BUN_TARGET=bun-linux-x64    bun run build:all
BUN_TARGET=bun-linux-arm64  bun run build:all
BUN_TARGET=bun-linux-x64-musl   bun run build:all
BUN_TARGET=bun-linux-arm64-musl bun run build:all
BUN_TARGET=bun-darwin-x64   bun run build:all
BUN_TARGET=bun-darwin-arm64 bun run build:all
BUN_TARGET=bun-windows-x64  bun run build:all
```

Release builds must inject a version into the binary and record checksums.

## Containers (Docker / Podman / Incus)

`Dockerfile` is a multi-stage build:

- `oven/bun` builds the frontend and the single binary,
- `debian:bookworm-slim` is the runtime, with `libasound2` present for the
  upcoming ALSA transport.

```bash
docker build -f Dockerfile -t mixer-maestro:local .
docker run --rm --network host \
  -v "$PWD/mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro" \
  -e MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json \
  mixer-maestro:local
# Main    http://host:8091/
# Flows   http://host:8091/flows/
# Mixer   http://host:8091/mixer/
```

`compose.yaml` is a demo-first example. Podman works with the same Dockerfile;
use `podman build --format docker` if you want the healthcheck metadata preserved.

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

Build multi-arch images with Buildx (`linux/amd64`, `linux/arm64`). The
container runtime is glibc-based. Separate musl builds are available for
OpenWrt; see [openwrt.md](openwrt.md).

## OpenWrt packages

`bun run package:openwrt` consumes the musl binaries built with
`bun-linux-x64-musl` / `bun-linux-arm64-musl` and writes:

- `mixer-maestro-<version>-openwrt-aarch64.tar.gz`
- `mixer-maestro-<version>-openwrt-x86_64.tar.gz`
- `mixer-maestro_<version>_aarch64_cortex-a53.ipk`
- `mixer-maestro_<version>_aarch64_generic.ipk`
- `mixer-maestro_<version>_x86_64.ipk`
- `mixer-maestro_<version>_aarch64_cortex-a53.apk`
- `mixer-maestro_<version>_aarch64_generic.apk`
- `mixer-maestro_<version>_x86_64.apk`

The tarballs contain `usr/bin/mixer-maestro`, a procd init script and the
packaged config. The `.ipk` (opkg) and `.apk` (apk) packages declare
`Depends: libstdcpp`, which `libstdcpp6` provides. The `.ipk` files are gzipped
tar archives, as OpenWrt opkg expects; the `.apk` files use the apk v3 format
and are generated with `apk mkpkg` in an Alpine container, so Docker is needed
for `package:openwrt`. See [openwrt.md](openwrt.md).

## Debian and RHEL packages

`packaging/nfpm.yaml` builds both formats from the compiled binary, systemd
unit, sysusers/tmpfiles entries and docs:

```bash
VERSION=0.7.12 ARCH=amd64 \
  nfpm package -f packaging/nfpm.yaml -p deb -t dist-pkg
VERSION=0.7.12 ARCH=amd64 \
  nfpm package -f packaging/nfpm.yaml -p rpm -t dist-pkg
```

Installed layout:

| Path | Purpose |
| --- | --- |
| `/usr/bin/mixer-maestro` | binary |
| `/etc/mixer-maestro/config.json` | packaged demo config (conffile) |
| `/etc/mixer-maestro/config.example.json` | full example |
| `/var/lib/mixer-maestro` | writable data |
| `/usr/lib/systemd/system/mixer-maestro.service` | unit |
| `/usr/lib/sysusers.d/...` | service user |
| `/usr/lib/tmpfiles.d/...` | directories |

The service runs as `mixer-maestro`, supplementary group `audio`, with
`ProtectSystem=strict` and journald logging. It is not enabled automatically.

For RTP-only installs the ALSA dependency is unnecessary; split the package
dependencies when the USB transport is finalized.

## Windows and macOS

Planned artifacts:

- **Windows:** portable zip + MSI (WiX or Inno Setup), optional Windows service
  wrapper (WinSW), config under `%ProgramData%\mixer-maestro`, firewall rules
  for TCP 8091 / UDP 10023 / RTP range.
- **macOS:** `.pkg` with a LaunchDaemon, config under
  `/usr/local/etc/mixer-maestro`, logs to unified logging, signed and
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

## GitHub releases, GHCR and package repositories

`.github/workflows/release.yml` runs on `v*` tags:

1. test (`bun run check`, `bun test`),
2. build native/cross-target binaries and portable archives,
3. build amd64/arm64 `.deb` and `.rpm` packages, plus OpenWrt musl archives, `.ipk` and `.apk` packages,
4. push multi-arch images to GHCR,
5. attach packages and `SHA256SUMS` to the GitHub release,
6. regenerate the APT and RPM repositories on the `gh-pages` branch.

Tag format is `v<semver>`:

```bash
git tag v0.7.12
git push origin v0.7.12
```

Published URLs:

- Container: `ghcr.io/phedders/mixermaestro`
- APT: `https://phedders.github.io/MixerMaestro/apt`
- RPM: `https://phedders.github.io/MixerMaestro/rpm`
- Releases: `https://github.com/phedders/MixerMaestro/releases`

### One-time GitHub setup

1. Allow Actions to run for the repository.
2. After the first release creates the `gh-pages` branch, open
   **Settings → Pages**, choose **Deploy from a branch**, branch `gh-pages`,
   folder `/`, and save.
3. For private GHCR packages, open the package settings and set visibility to
   public if unauthenticated pulls are wanted.
4. Optional package signing:
   - create a signing key,
   - export the armored private key,
   - add repository secrets `GPG_PRIVATE_KEY` and `GPG_PASSPHRASE`.

Without the GPG secret the workflow publishes **unsigned** APT/RPM repositories
and the generated index explains the `[trusted=yes]` / `gpgcheck=0` alternative.

### Package signing key

```bash
gpg --quick-generate-key "Mixer Maestro Packages <packages@example.com>" rsa4096 sign 0
gpg --armor --export-secret-keys "Mixer Maestro Packages" > mixer-maestro-signing-key.asc
```

Add the file contents as `GPG_PRIVATE_KEY`; keep it out of the repository.

### Repository layout

```text
gh-pages/
  index.html
  apt/
    pool/main/m/mixer-maestro/*.deb
    dists/stable/main/binary-amd64/Packages.gz
    dists/stable/main/binary-arm64/Packages.gz
    dists/stable/Release
    dists/stable/InRelease        # when signed
  rpm/
    *.rpm
    repodata/
    RPM-GPG-KEY-mixer-maestro     # when signed
```

The repository job downloads the previous `gh-pages` content, copies new
packages into the pool, regenerates metadata and republishes the whole site, so
older versions remain installable.

### Container tags

Each release publishes:

- `<version>` (without the leading `v`)
- `latest`

Images are multi-arch `linux/amd64` and `linux/arm64` and include OCI source,
version, title and description labels.

## Notes

- `apps/proxy/server/embedded-assets.generated.ts` is generated; regenerate it
  whenever the UI changes (`bun run embed:proxy`).
- `dist-bin/` and `dist-pkg/` are build outputs and are ignored.
- The generated base64 asset module adds roughly 0.6 MiB; the Bun runtime is the
  dominant part of the ~105 MiB uncompressed binary.
- Keep config and tokens outside the binary; they are site-specific secrets.
