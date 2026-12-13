# MIDI control surfaces

Planned and partially implemented support for physical control surfaces on the
X32, driven by Mixer Maestro: Behringer **X-TOUCH / X-TOUCH EXTENDER**,
**BCF2000**, **BCR2000**, generic **Mackie Control (MCU)**, **Mackie HUI /
Baby HUI / MUI** and generic MIDI controllers.

![Mixer surface](mixer.png)

## Decisions

- **Protocol is selected per unit.** X-TOUCH units run MCU mode. BCF2000 and
  BCR2000 can run their MCU, Baby HUI or generic MIDI presets; individual units
  may override their profile protocol. The full X-TOUCH is not used in XCtrl
  mode, so all controls are owned by `mixer-maestro`.
- **Generic MIDI defaults** are CC7 faders on MIDI channels 1–8, relative V-pot
  CC16–23 on channel 1, and MCU-style note numbers for switches.
- **M-VAVE SMC-Mixer** uses its DAW/Mackie mode: pitch-bend faders on MIDI
  channels 1–8, sign-bit CC16–23 encoders and MCU-style notes. Its faders are
  not motorised, so no fader feedback is sent. Over USB or Bluetooth MIDI.
- **Soft takeover for non-motorised faders.** The fader is ignored until it
  comes within roughly 2% of the desk's current value, then it takes over. The
  latch re-arms after 1.5 seconds without movement. Set `softTakeover: false`
  on a unit to disable it, or `softTakeover: true` to force it on.
- **Motor feedback is re-asserted on touch release.** A motorised controller
  ignores fader feedback while you hold the fader. On release the engine sends
  the position again even if it believes it is unchanged, so a dropped frame
  cannot leave the motor at an old position. RTP-MIDI feedback uses an
  immediate timestamp (0) so it is never scheduled against a skewed clock.
- **RTP-MIDI is the primary transport.** Each unit has its own IP address and
  RTP-MIDI session. Both an embedded Node RTP-MIDI endpoint and an external
  `rtpmidid` setup will be supported behind the same transport interface.
- **Local USB is also supported** through ALSA sequencer, with PipeWire/JACK
  bridges using the same endpoint abstraction.
- **MQTT comes later.** REST/WebSocket control lands first; the action/event
  model is designed to publish to MQTT without changing the engine.
- **Modes are user data, not code.** Bank width/striding, master-fader target,
  button bindings and split/joint layouts are all configurable per mode.

Hardware facts that shape the model:

| Device | Faders | Encoders | Display | Protocol |
| --- | --- | --- | --- | --- |
| X-TOUCH | 8 + master | 8 | colour scribbles | MCU |
| X-TOUCH EXTENDER | 8 | 8 | colour scribbles | MCU |
| BCF2000 | 8 | 8 | none | MCU / HUI / generic |
| BCR2000 | none | 8 | none | MCU / generic; encoders move faders |
| Mackie Control (MCU) | 8 + master | 8 | monochrome scribbles | MCU |
| Mackie HUI / MUI | 8 | 8 | none | HUI note/CC layout |
| M-VAVE SMC-Mixer | 8 | 8 | none | MCU DAW mode; 43 buttons, BLE/USB MIDI |
| Generic MIDI | 8 | 8 | none | CC7 / CC16–23 / notes |

Because the extenders and encoder-only units have no bank controls, the full
X-TOUCH, the web page or an API/MQTT client drives their banks.

## Model

A **surface profile** describes the physical controls. A **mode** assigns units
to bank groups and binds remaining buttons to actions.

```jsonc
{
  "id": "16ch-dca",
  "name": "16ch + DCA master",
  "groups": {
    "channels": {
      "units": ["ext-1", "ext-2"],
      "layer": "channels",
      "offset": 0,
      "stride": 16,
      "rememberOffset": true
    },
    "dca": {
      "units": ["xtouch"],
      "layer": "dcas",
      "wrap": true
    }
  },
  "units": {
    "ext-1": { "group": "channels" },
    "ext-2": { "group": "channels" },
    "xtouch": { "group": "dca", "masterFader": { "kind": "main", "id": "st" } }
  },
  "bindings": {
    "xtouch.bank-left":        { "action": "bank.step", "group": "dca", "delta": -1 },
    "xtouch.bank-right":       { "action": "bank.step", "group": "dca", "delta": 1 },
    "xtouch.transport-rewind":  { "action": "bank.step", "group": "channels", "delta": -1 },
    "xtouch.transport-forward": { "action": "bank.step", "group": "channels", "delta": 1 },
    "xtouch.f1":               { "action": "mode.activate", "mode": "wide-24" }
  }
}
```

Key rules:

- Bank offsets live on **groups**, not units.
- A unit belongs to at most one fader group per mode.
- The full unit’s ninth fader is **outside** the group and targets
  `main`, `dca`, `bus`, `channel` or the current `selected` strip.
- Any physical button can be bound to any group/mode/layer action.
- Layers are `channels`, `buses`, `matrices`, `dcas`, `mains`, or `custom`
  (an ordered list).
- `stride` is optional: 16-channel groups can page by 16 or by 8 with overlap.
- `layers` is an optional ordered list for bank-type switching, for example
  `["channels", "buses", "matrices", "dcas"]`. Bind a button to `layer.step`
  to move through it.
- `rememberOffset` preserves a group’s position across mode changes; otherwise
  the mode’s `offset` is used.
- The Surfaces editor exposes this order as **Fader bank order** chips with
  add, remove and move up/down controls.

### Included example modes

- **16ch + DCA master** — two extenders linked as 1–16 / 17–32; the X-TOUCH
  shows DCAs and its transport buttons page the extenders.
- **Wide 24** — all three units linked into one 24-channel bank.
- **Monitor split** — extender 1 pages a custom vocal list, extender 2 pages
  monitor buses, X-TOUCH stays on DCAs; independent bank controls.

## Transport layer

`server/surfaces/transport.ts` defines a tiny `MidiEndpoint` interface:

```ts
interface MidiEndpoint {
  open(): Promise<void>
  send(data: Uint8Array): void
  onMessage(handler: (data: Uint8Array) => void): () => void
  onClose(handler: (reason: string) => void): () => void
  close(): void
}
```

Planned implementations:

1. **Embedded RTP-MIDI** — AppleMIDI session initiator/listener inside Node,
   discovered via mDNS with static-IP fallback.
2. **`rtpmidid`** — the Linux daemon exposes RTP-MIDI peers as ALSA sequencer
   ports; Mixer Maestro sees them as ordinary MIDI endpoints.
3. **USB / ALSA** — class-compliant interfaces via ALSA sequencer.
4. **PipeWire / JACK** — exposed through ALSA bridges (or an RtMidi JACK
   backend later).

### av-ws-bridge transport

The first implemented transport is Service Maestro's `av-ws-bridge`. Run the
bridge next to the controller hardware with the **generic** model, then point a
surface unit at it:

```json
{
  "id": "smc",
  "model": "smc-mixer",
  "transport": "ws-bridge",
  "endpoint": "ws://controller-host:9123",
  "device": "smc",
  "token": "optional-shared-secret"
}
```

The bridge must be started with `-model generic`; the `v1hd` and `x32` models
use fixed control maps and do not forward raw MIDI. Incoming `midi` events are
fed to the normal surface decoder and outgoing LED/fader feedback is sent as a
`raw` command.

PipeWire MIDI sources are read-only, so use USB/ALSA, serial or TCP when the
controller needs feedback. Bluetooth MIDI works for input through PipeWire.

### Bluetooth MIDI and ALSA

Linux exposes Bluetooth LE MIDI devices through BlueZ as **ALSA sequencer**
clients, for example:

```text
client 129: 'SMC-Mixer'
    0 'SMC-Mixer Bluetooth'
```

`av-ws-bridge`'s ALSA backend opens **raw MIDI** devices such as
`/dev/snd/midiC0D0`, not sequencer clients. PipeWire sees the same device as a
capture-only port, so it cannot provide LED or fader feedback.

The simplest way to get full feedback is the controller's **USB MIDI** port.
It appears as a normal raw MIDI device:

```sh
ls /dev/snd/midi*
amidi -l
```

Point the bridge at the stable `/dev/snd/by-id/...` path:

```sh
av-ws-bridge -listen 0.0.0.0:9123 -tray=false -model generic \
  -midi /dev/snd/by-id/usb-...
```

For Bluetooth without USB, bridge the sequencer client to a virtual raw MIDI
device with `snd-virmidi`:

```sh
sudo modprobe snd-virmidi midi_devs=1
ls /dev/snd/midi*
aconnect -l
```

This creates a `VirMIDI` client. Connect both directions, using the real client
and port numbers from `aconnect -l`:

```sh
# SMC output -> VirMIDI input
aconnect 129:0 28:0
# VirMIDI output -> SMC input
aconnect 28:1 129:0
```

Then start the bridge on the new raw MIDI device:

```sh
av-ws-bridge -listen 0.0.0.0:9123 -tray=false -model generic \
  -midi /dev/snd/midiC3D0
```

Make the module persistent:

```sh
echo snd-virmidi | sudo tee /etc/modules-load.d/virmidi.conf
```

Run the two `aconnect` commands from a systemd unit or login script after the
Bluetooth device connects. Feedback depends on the BlueZ/BlueZ-MIDI
implementation exposing a writable port; verify LEDs and faders after connecting
the loopback. If output does not work, use USB.

For RTP, set the units as **RTP slaves** and let the proxy initiate the
sessions. Use wired Ethernet and DHCP reservations or static addresses. Each
device gets its own session/IP.

### Web configuration

The **Configure** button on the Surfaces page edits the controller units, the
modes/bindings JSON and each group's **Fader bank order**. Saving applies the new runtime immediately and writes
the `surfaces` block back to the active config file, so the web UI and manual
file editing stay in sync.

In Docker the config must be mounted writable:

```yaml
volumes:
  - ./mixer-maestro.config.json:/etc/mixer-maestro/config.json:rw
```

and the container uid needs write access:

```sh
setfacl -m u:10001:rw mixer-maestro.config.json
```

`PUT /proxy/api/surfaces/config` accepts either a raw surfaces object or
`{"surfaces": {...}}`; send `{"surfaces": null}` to disable the surface runtime.
Changes require the `surfaces: admin` grant.

### Interactive button learn

The Surfaces editor has a **Learn a button** section. Choose the unit, provide
an action JSON object, press **Learn**, then press the physical button. The next
button/note press is captured as `<unit>.<control>` and added to the active
mode's `bindings`; the config file is updated immediately.

Examples:

```json
{"action":"bank.step","group":"channels","delta":1}
{"action":"layer.step","group":"channels","delta":1}
{"action":"mode.activate","mode":"xtouch"}
{"action":"master.target","target":{"kind":"main","id":"st"}}
```

Slot buttons can be learned individually, e.g. `smc.mute-1`, and a learned
binding overrides the default mute/select action. Raw notes without a named
MCU control are stored as `note:<channel>:<note>`.

`POST /proxy/api/surfaces/learn` accepts `{"unitId":"smc","action":{...}}` and
waits up to 15 seconds for the press.

### Controller input monitor

Each row in **Active units** has a **Monitor** button. It opens that unit's
live fader positions, encoder deltas, slot/transport button states and last
event. The popup does not open automatically. The same data is available from
`GET /proxy/api/surfaces` under `inputs`.

## Implemented core

The transport-agnostic foundation is in place:

- `shared/surfaces.ts` — profiles, layers, slot targets, modes, groups,
  bindings, address mapping.
- `server/surfaces/mcu.ts` — MCU fader/encoder/button/touch/SysEx codec,
  scribble text and colour messages. HUI shares the channel/transport note
  layout and uses the same decoder.
- `server/surfaces/generic-midi.ts` — generic CC fader/V-pot decoder and
  feedback encoder.
- `server/surfaces/layout.ts` — mode validation, group resolution, banking,
  layers, custom lists, selection and master target.
- `server/surfaces/engine.ts` — protocol-selected feedback, motor echo
  suppression, touch handling, LEDs, scribbles, encoder-as-fader support and
  mode/button actions.
- `server/surfaces/transport.ts` — endpoint interface and virtual endpoint
  pair for tests.
- `server/surfaces/defaults.ts` — the three example modes.
- `server/surfaces/manager.ts` — active mode, quick switching and
  offset-preserving transitions.
- `server/surfaces/proxy-console.ts` — adapter over the proxy’s parameter store
  and policy-checked writes.
- `tests/surfaces-*.test.ts` — 21 tests covering layouts, banking, bindings,
  custom lists, mode switching, MCU codec, feedback and virtual surfaces.

The next integration step is the actual RTP/ALSA endpoint factory, followed by
per-device MIDI learn and the mode API.

## Next slices

1. **Proxy adapter** — surface writes go through the existing operator/admin
   policy; parameter changes feed faders, LEDs and scribbles.
2. **RTP/ALSA transports** — embedded RTP-MIDI plus optional `rtpmidid` and
   ALSA USB; device discovery and stable IDs.
3. **MIDI learn** — map arbitrary CC/note controllers and store BCF2000 /
   BCR2000 presets and protocol overrides.
4. **Web Surfaces page** — linked/split group editor, drag channels into slots,
   binding “Learn” mode, mode tiles and a performance quick bar.
5. **Mode API** — `POST /api/surfaces/mode`, WebSocket state/commands; MQTT
   later on the same event bus.
6. **Hardware validation** — X-TOUCH, BCF2000, BCR2000 and an MCU/HUI device;
   confirm fader resolution, touch notes, scribble colour SysEx and button maps.
7. **Master behaviour** — bank master, DCA master, selected-channel strip and
   transport-button presets.
