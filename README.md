# Mixer Maestro

One Bun-compiled binary, one container image and one set of OS packages for the
Behringer X32 / Midas M32 ecosystem, with experimental X-Air/XR and WING
support plus Allen & Heath SQ.

One public port, one auth session, one launcher.

| Path | App | Responsibility |
| --- | --- | --- |
| `/` | **Main** | Stats, app launcher, settings and local user management. |
| `/flows` | **Flows** | Read-only signal-flow explorer, scene import and I/O naming. |
| `/mixer` | **Mixer** | Web mixing desk: channels, buses, matrices, DCAs, sends, routing, scenes and access. |
| `/proxy` | **Proxy** | The only app connected to the desk: OSC/UDP, parameter store, auth, roles, policy and REST/WS API. |
| `/surfaces` | **Surfaces** | X-TOUCH, BCF2000, BCR2000, MCU, HUI/MUI, M-VAVE SMC-Mixer and generic MIDI routing, modes and transport status. |

Proxy is the central service. Flows, Mixer and Surfaces are clients of its
parameter store and API; external integrations use the same Proxy API. It
remembers past desks, restores the one marked **Auto** at startup and retries a
dropped connection with 1–30 s exponential backoff. Everything ships as one
binary with all web UIs embedded.

![Mixer surface](docs/mixer.png)

## Running with Service Maestro

Mixer Maestro focuses on the audio desk. For service planning, lyrics, set lists and
projector/stage displays, pair it with its sibling project
**[Service Maestro](https://github.com/phedders/ServiceMaestro)**.

Run both when the same team plans the service and mixes the sound:

- Build the service plan, song library and set lists in Service Maestro; keep desk
  control, routing, signal flow and surfaces in Mixer Maestro.
- Embed Mixer Maestro in the Service Maestro menu with `SM_MIXER_MAESTRO_URL`, giving
  operators one browser workspace for the service and the mix.
- Use one sign-in: Service Maestro issues short-lived assertions with per-user
  Mixer Maestro grants (`main`, `flows`, `mixer`, `proxy`, `surfaces`).
- Deploy either project on its own. The integration is optional and the projects do
  not share a database.

Service Maestro documentation, including the assertion contract and reverse-proxy
recipe, is at <https://github.com/phedders/ServiceMaestro>, with the integration notes
in [docs/mixer-maestro-integration.md](https://github.com/phedders/ServiceMaestro/blob/main/docs/mixer-maestro-integration.md).
Service Maestro packages are at <https://github.com/phedders/ServiceMaestro/releases>
and <https://phedders.github.io/ServiceMaestro-Packages/apt>.

## Install

Release artifacts are published from `v*` tags:

- **Containers:** `ghcr.io/phedders/mixermaestro`
- **Debian repository:** <https://phedders.github.io/MixerMaestro/apt>
- **RPM repository:** <https://phedders.github.io/MixerMaestro/rpm>
- **Portable archives, OpenWrt builds and packages:** <https://github.com/phedders/MixerMaestro/releases>

| Platform | Recommended install |
| --- | --- |
| Debian / Ubuntu | APT repository |
| Fedora / RHEL / openSUSE | RPM repository |
| Other Linux | Portable `linux-amd64` / `linux-arm64` tar.gz |
| OpenWrt / GL.iNet / Cudy (aarch64, x86_64) | OpenWrt tar.gz, `.ipk` (opkg) or `.apk` (apk) |
| macOS | `darwin-arm64` or `darwin-amd64` tar.gz |
| Windows | `windows-amd64.zip` |
| Any Docker/Podman host | GHCR container image |

### Debian / Ubuntu

The current repository is unsigned. Install it as trusted:

```bash
echo "deb [trusted=yes] https://phedders.github.io/MixerMaestro/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/mixer-maestro.list
sudo apt update
sudo apt install mixer-maestro
```

When the repository has a signing key configured, switch to the signed form:

```bash
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://phedders.github.io/MixerMaestro/apt/mixer-maestro.gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/mixer-maestro.gpg
echo "deb [signed-by=/etc/apt/keyrings/mixer-maestro.gpg] https://phedders.github.io/MixerMaestro/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/mixer-maestro.list
sudo apt update
sudo apt install mixer-maestro
```

The package installs:

| Path | Purpose |
| --- | --- |
| `/usr/bin/mixer-maestro` | combined binary |
| `/etc/mixer-maestro/config.json` | packaged config |
| `/etc/mixer-maestro/config.example.json` | full example |
| `/var/lib/mixer-maestro` | writable service data |
| `/usr/lib/systemd/system/mixer-maestro.service` | systemd unit |

### Fedora / RHEL / openSUSE

The current repository is unsigned. Set `gpgcheck=0`:

```bash
sudo tee /etc/yum.repos.d/mixer-maestro.repo >/dev/null <<'REPO'
[mixer-maestro]
name=Mixer Maestro
baseurl=https://phedders.github.io/MixerMaestro/rpm/
enabled=1
gpgcheck=0
REPO
sudo dnf install mixer-maestro
```

When signing is configured, set `gpgcheck=1` and add:

```ini
gpgkey=https://phedders.github.io/MixerMaestro/rpm/RPM-GPG-KEY-mixer-maestro
```

openSUSE can use the same repository with `zypper`/`rpm-md`.

### Linux portable

Download the archive for your architecture from the
[releases page](https://github.com/phedders/MixerMaestro/releases), then:

```bash
tar -xzf mixer-maestro-*-linux-amd64.tar.gz
cd mixer-maestro-linux-amd64
cp mixer-maestro.example.json mixer-maestro.config.json
./mixer-maestro
```

Use the `linux-arm64` archive on 64-bit ARM. The binary is glibc-linked; it is not
built for Alpine/musl.

### macOS

Download `mixer-maestro-*-darwin-arm64.tar.gz` (Apple Silicon) or
`mixer-maestro-*-darwin-amd64.tar.gz` (Intel), then:

```bash
tar -xzf mixer-maestro-*-darwin-*.tar.gz
cd mixer-maestro-darwin-*
cp mixer-maestro.example.json mixer-maestro.config.json
chmod +x mixer-maestro
./mixer-maestro
```

If Gatekeeper blocks the unsigned binary, either right-click → **Open** or:

```bash
xattr -d com.apple.quarantine ./mixer-maestro
```

macOS can use RTP-MIDI over Ethernet. USB MIDI support for macOS is planned; use
the container or an external RTP-MIDI bridge in the meantime.

### Windows

Download `mixer-maestro-*-windows-amd64.zip`, then in PowerShell:

```powershell
Expand-Archive .\mixer-maestro-*-windows-amd64.zip -DestinationPath .
cd .\mixer-maestro-windows-amd64
Copy-Item mixer-maestro.example.json mixer-maestro.config.json
.\mixer-maestro.exe
```

Allow the firewall prompt for **TCP 8091** (web UI) and **UDP 10023** (X32 OSC) if
you want other machines to reach it. The zip is the current Windows artifact; a
signed MSI is planned.

### OpenWrt / GL.iNet / Cudy

OpenWrt builds are available for **aarch64** and **x86_64** devices. Bun does
not produce armv7 or MIPS binaries, so older GL-B1300/AR750 and MIPS Cudy
routers are not supported.

The release provides `openwrt-aarch64`/`openwrt-x86_64` tarballs plus
`.ipk` (opkg) and `.apk` (apk) packages. Install `libstdcpp6` first, extract the
tarball at `/`, then enable the procd service:

```sh
opkg update && opkg install libstdcpp6   # OpenWrt 23.05/24.10, opkg
# or: apk add libstdcpp6                 # OpenWrt 25.12+, apk

tar -xzf mixer-maestro-*-openwrt-aarch64.tar.gz -C /
/etc/init.d/mixer-maestro enable
/etc/init.d/mixer-maestro start
```

The binary is about 100 MB, so use a device with enough flash or extroot/USB
storage. See [docs/openwrt.md](docs/openwrt.md) for supported devices, firewall
rules and package details.

### Containers

The published image is Linux/multi-arch (`linux/amd64` and `linux/arm64`):

```bash
docker pull ghcr.io/phedders/mixermaestro:latest
```

The published package is **public**. If a pull returns `401 Unauthorized`, the
package may be private in your fork; make it public in its GitHub package
settings, or authenticate:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u YOUR_GITHUB_USER --password-stdin
```

#### Linux with host networking

Host networking is recommended for RTP-MIDI and X32 discovery:

```bash
docker run -d --name mixer-maestro --restart unless-stopped \
  --network host \
  -v "$PWD/mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro" \
  -e MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json \
  ghcr.io/phedders/mixermaestro:latest
```

Podman:

```bash
podman run -d --name mixer-maestro --restart unless-stopped \
  --network host \
  -v "$PWD/mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro" \
  -e MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json \
  ghcr.io/phedders/mixermaestro:latest
```

#### Incus OCI application container

Incus 6.3+ can run the GHCR image directly as an OCI application container, with
no Docker daemon. `skopeo` and `umoci` must be installed on the Incus host.

```bash
incus remote add ghcr https://ghcr.io --protocol=oci
incus launch ghcr:phedders/mixermaestro:latest mixer-maestro
```

OCI instances are volatile, so attach persistent config and data directories
before putting the instance into use:

```bash
sudo mkdir -p /srv/mixer-maestro/etc /srv/mixer-maestro/data
sudo cp mixer-maestro.config.json /srv/mixer-maestro/etc/config.json
incus config device add mixer-maestro config disk source=/srv/mixer-maestro/etc path=/etc/mixer-maestro shift=true
incus config device add mixer-maestro data disk source=/srv/mixer-maestro/data path=/var/lib/mixer-maestro shift=true
incus config set mixer-maestro environment.MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json
```

Publish the web UI and downstream OSC ports:

```bash
incus config device add mixer-maestro web proxy listen=tcp:0.0.0.0:8091 connect=tcp:127.0.0.1:8091
incus config device add mixer-maestro osc proxy listen=udp:0.0.0.0:10023 connect=udp:127.0.0.1:10023
incus restart mixer-maestro
```

Then open <http://localhost:8091/>. The proxy devices do not forward the RTP-MIDI
range; for RTP-MIDI or X32 broadcast discovery, attach the instance to a bridged
or macvlan network so it has a LAN address.

```bash
incus config set mixer-maestro boot.autostart true
```

Update with the new image tag; disk devices survive the rebuild:

```bash
incus rebuild ghcr:phedders/mixermaestro:latest mixer-maestro
```

Incus does not use Docker's `HEALTHCHECK` or restart-policy fields; boot autostart
and an external uptime check are the equivalent controls. A private GHCR package
needs Incus 6.15+ with a credentials helper, or make the package public.

#### Docker Desktop on macOS and Windows

Docker Desktop does not support `--network host` in the same way as Linux. Publish
the ports explicitly:

```bash
docker run -d --name mixer-maestro --restart unless-stopped \
  -p 8091:8091/tcp \
  -p 10023:10023/udp \
  -p 5004-5100:5004-5100/udp \
  -v "/absolute/path/to/mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro" \
  -e MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json \
  ghcr.io/phedders/mixermaestro:latest
```

Use WSL2/Linux containers, not Windows container mode. On Windows, an absolute
path such as `C:\mixer-maestro\mixer-maestro.config.json` must be converted to a
path Docker Desktop can mount, for example:

```powershell
docker run -d --name mixer-maestro --restart unless-stopped `
  -p 8091:8091/tcp -p 10023:10023/udp -p 5004-5100:5004-5100/udp `
  -v "C:\mixer-maestro\mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro" `
  -e MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json `
  ghcr.io/phedders/mixermaestro:latest
```

#### Compose

```yaml
services:
  mixer-maestro:
    image: ghcr.io/phedders/mixermaestro:latest
    container_name: mixer-maestro
    restart: unless-stopped
    network_mode: host
    volumes:
      - ./mixer-maestro.config.json:/etc/mixer-maestro/config.json:ro
    environment:
      MIXER_MAESTRO_CONFIG: /etc/mixer-maestro/config.json
```

For Docker Desktop, replace `network_mode: host` with the three `ports:` entries
from the section above.

#### USB/ALSA surfaces in Docker/Podman

USB MIDI and ALSA need device access on the host:

```bash
docker run ... --device /dev/snd --group-add audio ghcr.io/phedders/mixermaestro:latest
```

RTP-MIDI is the portable container transport; USB passthrough is host-specific.

## First start

Open <http://localhost:8091/>. Each app:

- Main: <http://localhost:8091/>
- Flows: <http://localhost:8091/flows/>
- Mixer: <http://localhost:8091/mixer/>
- Proxy health: <http://localhost:8091/proxy/api/health>

Without a config the Proxy starts in demo mode. It prints a generated admin token
on first start; add users and tokens to the config for repeatable access. In a
package install, check the journal:

```bash
journalctl -u mixer-maestro -n 100 --no-pager
```

## Configuration

Copy `mixer-maestro.example.json` to `mixer-maestro.config.json` (standalone) or
edit `/etc/mixer-maestro/config.json` (package) and set at least:

```json
{
  "mixer": "x32",
  "desk": "192.168.1.100:10023",
  "webPort": 8091,
  "oscPort": 10023,
  "users": [
    { "name": "admin", "role": "admin", "token": "replace-this-token" }
  ]
}
```

Common settings:

| Key | Meaning |
| --- | --- |
| `mixer` | `x32`, `xair`, `wing` or `sq` |
| `desk` | `demo` or `host[:port]`; port defaults per mixer family |
| `webPort` | public web/API port, default `8091` |
| `oscPort` | downstream OSC/UDP port, default `10023` (X-Air `10024`, WING `2223`) |
| `oscListeners` | optional list of extra/replacement listeners, e.g. `["0.0.0.0:10023","[::]:10023"]` |
| `clientTtlSeconds` | UDP/Web OSC client timeout, default `60` |
| `advertiseHost` | IP advertised in `/xinfo` and `/status`; empty uses the route source |
| `advertiseName` | display name advertised to controllers; empty appends `(Proxy)` |
| `advertiseModel` | model string advertised in `/xinfo`; empty keeps the console model |
| `wled` | optional WLED meter output: protocol, host, LEDs, sources and style |
| `users` | local token users and roles |
| `acl` | CIDR → role rules for UDP client access |
| `sessionSecret` | cookie signing key |
| `serviceMaestroSecret` | shared HS256 key for signed Service Maestro assertions; empty disables |
| `tlsCertFile` / `tlsKeyFile` | optional certificate/key; set both to serve HTTPS directly |
| `deskHistory` | managed automatically from the Proxy page |

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MIXER_MAESTRO_CONFIG` | `mixer-maestro.config.json` | config path |
| `MIXER_MAESTRO_MIXER` | `x32` | `x32`, `xair`, `wing` or `sq` |
| `MIXER_MAESTRO_DESK` | demo | console `host[:port]` or `demo` |
| `MIXER_MAESTRO_WEB_PORT` | `8091` | web/API port |
| `MIXER_MAESTRO_OSC_PORT` | `10023` | downstream OSC/UDP port |
| `MIXER_MAESTRO_OSC_LISTENERS` | — | comma-separated listener addresses |
| `MIXER_MAESTRO_ADVERTISE_HOST` | auto | IP advertised in `/xinfo` and `/status` |
| `MIXER_MAESTRO_ADVERTISE_NAME` | console + `(Proxy)` | display name advertised to controllers |
| `MIXER_MAESTRO_ADVERTISE_MODEL` | console model | model advertised in `/xinfo` |
| `MIXER_MAESTRO_ADMIN_TOKEN` | generated | initial admin token |
| `MIXER_MAESTRO_SESSION_SECRET` | generated | cookie signing key |

## Connecting a mixer

| Mixer family | Default port | Transport | Status |
| --- | --- | --- | --- |
| X32 / M32 (`x32`) | 10023 | OSC/UDP | stable |
| X-Air / XR / MR (`xair`) | 10024 | OSC/UDP | experimental |
| WING (`wing`) | 2223 | OSC/UDP | experimental |
| SQ-5/6/7 (`sq`) | 51325 | MIDI/TCP | experimental |

For X32/M32, put the console and this machine on the same network and allow UDP
`10023`. Press **Scan** in Flows to broadcast `/xinfo`, or set the host manually.
X-Air, WING and SQ currently use manual host/port configuration.

See [docs/mixers.md](docs/mixers.md) for protocol coverage, limitations and
hardware-test requirements.

### Third-party X32 / X-Air controllers

The Proxy speaks ordinary X32 Xremote, so apps connect to the **Proxy machine's
IP** on UDP `10023` exactly as they would connect to a console. Using the same
port number is intentional: ports belong to an IP address, so the Proxy is
`proxy-ip:10023` while the console remains `desk-ip:10023`. The Proxy's outbound
desk connection uses an ephemeral local port.

- **Mixing Station** — `/xremote` events, periodic sync reads and RTA meters.
- **X32-Mix / X32-Edit** — `/subscribe` and `/formatsubscribe` polling.
- **Companion, QLab, ShowKontrol and custom OSC scripts**.
- **X-LIVE card control** — transport and `/-urec` paths (admin role).

X-Air / XR / MR controllers use the same proxy pattern on **UDP `10024`** when
`mixer` is `xair`. Native unpadded bus/FX indices are translated to the
canonical X32-shaped store. This adapter is experimental and has not been
validated on hardware.

Raw OSC is also available over WebSocket at `ws://host:8091/proxy/osc` for
browser-based controllers. Send binary OSC frames; the existing session cookie,
a bearer token, or `?token=...` authenticates the connection. The proxy returns
binary OSC, including subscriptions and meter streams.

No app needs to know the Proxy exists. Two things to check:

1. **Give the app permission.** The default role is `viewer` (read-only) because
   third-party apps cannot send the Mixer Maestro token login. Add an ACL rule
   for the controller's subnet or address in the config:

   ```json
   "acl": [
     { "cidr": "192.168.1.0/24", "role": "operator", "label": "controllers" }
   ]
   ```

   Use `operator` for faders, mutes, pans and sends, or `admin` for names,
   routing, scenes and X-LIVE transport. You can also pin a connected endpoint
   temporarily from **Proxy → Clients & access**.

2. **Choose the Proxy during discovery.** A broadcast `/xinfo` can list both the
   real console and the Proxy. The Proxy advertises its own IP and a
   `(Proxy)`-suffixed name, so select that entry; connecting straight to the
   console bypasses policy and the parameter store. Broadcast discovery does not
   cross VLANs, WireGuard/VPN links, or Docker/Podman/Incus bridge networks — in
   those cases add the Proxy IP manually (port `10023`).

Meter banks `0`–`15`, `/meters`, `/batchsubscribe` + `/renew` and
`/formatsubscribe` are supported. See [docs/proxy.md](docs/proxy.md) for the
protocol details.

If an app cannot connect, confirm the listener is actually on `10023`:

```bash
ss -lunp | grep 10023
```

The startup banner also prints the real address, for example
`OSC proxy listening on udp://0.0.0.0:10023`. If it shows another port, change
`oscPort` in the config and restart. For a container, check the published UDP
mapping with `docker port <container>` or `incus config device show`.

## Apps

- **Main** — launcher, stats, local users and settings.
- **Mixer** — channels, AUX, buses, matrices, DCAs, sends, routing, scenes,
  access, EQ/processor popups and spill views.
- **Flows** — signal-flow explorer, filters, stereo links, scene import and I/O
  naming.
- **Surfaces** — controller profiles for X-TOUCH, BCF2000, BCR2000, MCU, HUI/MUI,
  M-VAVE SMC-Mixer and generic MIDI.
- **WLED** — optional meter-driven LED strip output from a selected channel,
  bus, main or FX source; see [docs/wled.md](docs/wled.md).
- **Proxy** — desk connection, UDP clients, policy, raw OSC and diagnostics.

### TuiMixer terminal client

[TuiMixer](https://github.com/phedders/TuiMixer) is a separate terminal UI for
the same Proxy API. It covers channels and AUX faders/meters, buses, sends,
DCAs and mains for every mixer family MixerMaestro supports, with operator/
admin writes and a viewer read-only mode. It is packaged independently with
its own APT/RPM repositories:

- Source: <https://github.com/phedders/TuiMixer>
- Packages: <https://phedders.github.io/TuiMixer/>

## WLED output

The Proxy can drive an LED strip from a selectable channel, bus, main or FX
meter over DRGB/DNRGB, DDP, E1.31 or Art-Net. A priority list chooses which
source is active, with bar/solid/dot styles and a configurable gradient. Use
**Proxy → WLED output** or the `wled` config block.

See [docs/wled.md](docs/wled.md) for the config block, source priority,
LED styles and transport settings.

## Flows

### Connecting a real console

1. Put the X32 and this machine on the same network.
2. Make sure UDP `10023` reaches the console.
3. Press **Scan** to broadcast `/xinfo` across every local IPv4 network and list
   the consoles that answer. Click a result to connect.
4. Or enter the IP in the app and press **Connect**. The same button becomes
   **Disconnect** while a live session is active.

**Scan** enumerates every non-loopback IPv4 interface, sends `/xinfo` to each
broadcast address (plus `255.255.255.255`) on UDP `10023`, and collects replies
for about 2.5 seconds. Virtual interfaces (Docker, VPN) are included and shown in
the result.

### Naming physical I/O

The console stores routing, not what is plugged into it. Switch to **I/O names**
in the top bar to keep that information in Mixer Maestro:

![I/O naming sheet](docs/io-sheet.png)

- Inputs: Local 1–32, AES50 A 1–48, AES50 B 1–48, Card 1–32, USB 1–32, Aux 1–8.
- Outputs: Local 1–16, AES50 A/B 1–48, Card 1–32, USB 1–32, Aux 1–6, P16 1–16,
  AES/EBU 1–2.

AES50 device chains are probed from `/-stat/aes50/A` and `/-stat/aes50/B`, so
the sheet splits each port into the real stage boxes — S16 (16 inputs), SD8 (8),
S32 (32), and so on — with any remaining channels shown as **Spare**. Input
nodes also show the stage-box name in their description.

Each bank and stage unit can be named, and each socket can have its own name.
**Auto-name** fills a unit with `<unit name> <channel>`; blank fields fall back
to the console position. Names apply immediately to input/output nodes and
DOT/SVG exports.

The sheet is **not stored on the desk**. It is kept in the browser automatically,
and **Save JSON / Load JSON** let you keep a copy next to a show file.

Each named socket has an implementation checkbox. Tick ports as they are
patched/commissioned, then use **Print / PDF** to generate an I/O patch report
with implemented/outstanding counts. Choose **Save as PDF** in the browser print
dialog. **Clear plan** resets only the tick marks.

### Opening a scene file or desk backup

No console is required for this path.

1. Press **Open scene**.
2. Choose a `.scn` file, or a `.zip` containing scenes from a desk/show backup.
3. If the archive contains more than one scene, pick one and press **Load scene**.

Scene values are stored in dB (`-oo` is silence) and converted through the same
level curve as a live desk. Pressing **Refresh** re-reads the last imported file.
`.snp` snippets are partial recalls and are not supported yet.

### L/C/R main view

The desk reports its panning mode through `/config/mono/mode`. The **Main output**
selector under Layers follows it by default: `LR+M` gives Main L/R + Mono, while
`LCR` gives separate Main L, Main C and Main R nodes. You can override it at any
time.

![L/C/R main view](docs/lcr-view.png)

### Filters and focus

- Aux In 1–8 appear as input strips with their own fader, live meter, bus sends
  and main route, read from `/auxin/*` rather than only when a channel uses an
  aux source.
- Selecting a node highlights it and every directly linked node and edge.
- Toggle whole sections and flow types off to reduce noise.
- **Show values** switches dB labels on edges and nodes.
- **Live meters** colours flows by live signal level.
- **Show silent routes** includes levels at −∞.
- **Show muted routes** includes routes leaving muted strips.
- **DCA affects** enables the DCA overlay and legend.
- Double-click a node or press **Zoom in** to focus on it and its neighbours.
- **Filter chain** keeps the full upstream and downstream path through a node.
- Mouse wheel or a two-finger pinch zooms; drag pans; **Fit** re-frames the graph.
- **Expand** hides side panels; **Maximise** fills the window with the canvas.
- **Stereo-linked pairs** are kept adjacent with a glow and link connector.
- **Horizontal spread** (`1.00×`–`4.00×`, default `2.00×`) adds room between
  columns when routes overlap.

### Exporting

- **Export DOT** downloads the filtered graph as Graphviz DOT.
- **Export SVG** downloads the full filtered graph as SVG.

The HTTP API also exposes graph, snapshot and scene-import endpoints:

```bash
curl http://localhost:8091/flows/api/graph.dot > mixer-maestro.dot
curl http://localhost:8091/flows/api/graph > mixer-maestro.json
curl http://localhost:8091/flows/api/snapshot > console-snapshot.json
curl --data-binary @show.scn 'http://localhost:8091/flows/api/import?name=show.scn'
```

DOT uses a light palette for print; in-app SVG uses the dark UI theme. `/graph.dot`
hides −∞ and muted routes by default; add `silent=1` and/or `muted=1` to include
them.

## Service management

Package installs use systemd:

```bash
sudo systemctl enable --now mixer-maestro
sudo systemctl status mixer-maestro
sudo journalctl -u mixer-maestro -f
```

The service reads `/etc/mixer-maestro/config.json` and writes runtime data under
`/var/lib/mixer-maestro`. RTP-MIDI is the portable transport; USB/ALSA surfaces on
a Linux host need the service user in the `audio` group and access to `/dev/snd`.

## Documentation

- [Development and architecture](DEVELOPMENT.md)
- [Packaging, GHCR, APT/RPM repositories](docs/packaging.md)
- [Proxy API, policy and desk control](docs/proxy.md)
- [WLED output](docs/wled.md)
- [OpenWrt, GL.iNet and Cudy](docs/openwrt.md)
- [Control surfaces](docs/surfaces.md)
- [Mixer families: X32, X-Air, WING, SQ](docs/mixers.md)
- [Product architecture](docs/mixer-maestro.md)

## Updating

- **APT:** `sudo apt update && sudo apt install mixer-maestro`
- **RPM:** `sudo dnf upgrade mixer-maestro`
- **Container:** `docker pull ghcr.io/phedders/mixermaestro:latest`
- **Portable:** download the new archive from the releases page and replace the
  binary; keep your config file.

X32, M32 and WING are trademarks of their respective owners. This project is not
affiliated with Behringer or Midas. SQ is a trademark of Allen & Heath.
