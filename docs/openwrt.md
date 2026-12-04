# OpenWrt (GL.iNet, Cudy and similar)

Mixer Maestro can run directly on 64-bit OpenWrt routers, including many
GL.iNet and Cudy devices. It needs a **musl** build and the **libstdcpp6**
runtime package.

## Supported architectures

| Device architecture | Binary | Status |
| --- | --- | --- |
| `aarch64` | `linux-arm64-musl` | Supported |
| `x86_64` | `linux-x64-musl` | Supported |
| `armv7l` | — | Not supported by Bun |
| `mips` / `mips64` | — | Not supported by Bun |

Check the device with:

```sh
uname -m
```

Typical `aarch64` devices include GL.iNet GL-MT3000, GL-MT6000, GL-AXT1800,
GL-AX1800 and GL-MT2500, plus Cudy TR3000/WR3000. Older GL-B1300 (armv7) and
GL-AR750/AR750S (MIPS), and MIPS-based Cudy routers, cannot run the Bun binary.

## Requirements

- OpenWrt 23.05/24.10 (opkg) or 25.12+ (apk)
- `libstdcpp6` installed (it provides `libstdcpp`)
- Roughly **100 MB free storage** for the binary
- 256 MB RAM recommended; 512 MB+ for comfortable use
- `aarch64` or `x86_64` CPU

Many travel routers have only 128 MB of flash. Use USB storage/extroot, or a
device with more NAND. The compressed package is smaller, but the installed
binary is about 100 MB.

## Install from the tarball

The release provides:

- `mixer-maestro-<version>-openwrt-aarch64.tar.gz`
- `mixer-maestro-<version>-openwrt-x86_64.tar.gz`

Install the runtime first:

```sh
# OpenWrt 23.05/24.10 / opkg
opkg update
opkg install libstdcpp6

# OpenWrt 25.12+ / apk
apk update
apk add libstdcpp6
```

Then extract and start:

```sh
tar -xzf mixer-maestro-<version>-openwrt-aarch64.tar.gz -C /
/etc/init.d/mixer-maestro enable
/etc/init.d/mixer-maestro start
```

Open `http://<router-ip>:8091/`.

## Install from the opkg package

The release also includes `.ipk` packages for common OpenWrt package
architectures:

```sh
opkg install ./mixer-maestro_<version>_aarch64_cortex-a53.ipk
```

Use `aarch64_generic` instead if that is your device's package architecture.
The package depends on `libstdcpp`, enables the procd service and preserves
`/etc/mixer-maestro/config.json` as a configuration file. OpenWrt `.ipk`
packages are gzipped tar archives, not Debian-style `ar` archives.

## Install from the apk package

OpenWrt 25.12 and later use `apk`. The release includes `.apk` packages for the
same package architectures:

```sh
apk add --allow-untrusted ./mixer-maestro_<version>_aarch64_cortex-a53.apk
```

The packages are not signed with an OpenWrt repository key, so
`--allow-untrusted` is required. Use `aarch64_generic` if that is your device's
package architecture. The apk package also depends on `libstdcpp`, enables the
procd service and preserves `/etc/mixer-maestro/config.json`.

## Configuration

The packaged config is `/etc/mixer-maestro/config.json` and starts in demo mode.
Edit at least:

```json
{
  "desk": "192.168.1.100:10023",
  "webPort": 8091,
  "oscPort": 10023,
  "users": [
    { "name": "admin", "role": "admin", "token": "replace-this-token" }
  ],
  "acl": [
    { "cidr": "192.168.1.0/24", "role": "operator", "label": "controllers" }
  ]
}
```

Restart after changes:

```sh
/etc/init.d/mixer-maestro restart
logread -f
```

The service is `/etc/init.d/mixer-maestro`, managed by procd. It runs
`/usr/bin/mixer-maestro` with `MIXER_MAESTRO_CONFIG=/etc/mixer-maestro/config.json`
and a working directory of `/var/lib/mixer-maestro`. It runs as `root`, as is
common for self-contained OpenWrt services; keep TCP `8091` and UDP `10023`
restricted to trusted LANs.

## Firewall

Allow the web UI and OSC on the LAN. For a typical `lan` zone:

```sh
uci add firewall rule
uci set firewall.@rule[-1].name='Mixer Maestro web'
uci set firewall.@rule[-1].src='lan'
uci set firewall.@rule[-1].proto='tcp'
uci set firewall.@rule[-1].dest_port='8091'
uci set firewall.@rule[-1].target='ACCEPT'

uci add firewall rule
uci set firewall.@rule[-1].name='Mixer Maestro OSC'
uci set firewall.@rule[-1].src='lan'
uci set firewall.@rule[-1].proto='udp'
uci set firewall.@rule[-1].dest_port='10023'
uci set firewall.@rule[-1].target='ACCEPT'

uci commit firewall
/etc/init.d/firewall reload
```

For controllers on another VLAN, allow UDP `10023` to the router and add an ACL
entry for that subnet. Broadcast discovery does not cross VLANs.

## Build

```sh
bun install
BUN_TARGET=bun-linux-arm64-musl bun run build:all
BUN_TARGET=bun-linux-x64-musl bun run build:all
VERSION=<version> bun run package:openwrt
```

Outputs are written to `dist-pkg/`.

## Limitations

- No armv7 or MIPS build; Bun only compiles x86_64 and aarch64.
- The binary is large for 128 MB flash devices; use extroot/USB storage.
- USB ALSA MIDI surfaces are not available on typical OpenWrt images; RTP-MIDI
  over the network remains the portable surface transport.
- WLED output works from the router, subject to the usual WLED realtime
  limitations and Wi-Fi reliability.
