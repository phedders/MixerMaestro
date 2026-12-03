# X-TOUCH surfaces

Planned and partially implemented support for Behringer **X-TOUCH** and
**X-TOUCH EXTENDER** units as physical control surfaces for the X32, driven by
`xremote-switch`.

![xremote-switch mixer](xremote-switch.png)

## Decisions

- **Every unit runs MCU mode.** The full X-TOUCH is not used in XCtrl mode, so
  all faders, buttons, encoders, LEDs and scribble strips are owned by
  `xremote-switch`.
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

| | X-TOUCH | X-TOUCH EXTENDER |
| --- | --- | --- |
| Faders | 8 + master | 8 |
| Scribble strips | yes | yes |
| Encoders | 8 | 8 |
| Bank / transport buttons | yes | no |
| XCtrl | yes | not supported |

Because the extenders have no bank controls, the full X-TOUCH, the web page or
an API/MQTT client drives their banks.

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
- `rememberOffset` preserves a group’s position across mode changes; otherwise
  the mode’s `offset` is used.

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
   ports; `xremote-switch` sees them as ordinary MIDI endpoints.
3. **USB / ALSA** — class-compliant interfaces via ALSA sequencer.
4. **PipeWire / JACK** — exposed through ALSA bridges (or an RtMidi JACK
   backend later).

For RTP, set the units as **RTP slaves** and let the proxy initiate the
sessions. Use wired Ethernet and DHCP reservations or static addresses. Each
device gets its own session/IP.

## Implemented core

The transport-agnostic foundation is in place:

- `shared/surfaces.ts` — profiles, layers, slot targets, modes, groups,
  bindings, address mapping.
- `server/surfaces/mcu.ts` — MCU fader/encoder/button/touch/SysEx codec,
  scribble text and colour messages.
- `server/surfaces/layout.ts` — mode validation, group resolution, banking,
  layers, custom lists, selection and master target.
- `server/surfaces/engine.ts` — MCU ↔ X32 feedback, motor echo suppression,
  touch handling, LEDs, scribbles, mode/button actions.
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
the web Surfaces page and the mode API.

## Next slices

1. **Proxy adapter** — surface writes go through the existing operator/admin
   policy; parameter changes feed faders, LEDs and scribbles.
2. **RTP/ALSA transports** — embedded RTP-MIDI plus optional `rtpmidid` and
   ALSA USB; device discovery and stable IDs.
3. **Web Surfaces page** — linked/split group editor, drag channels into slots,
   binding “Learn” mode, mode tiles and a performance quick bar.
4. **Mode API** — `POST /api/surfaces/mode`, WebSocket state/commands; MQTT
   later on the same event bus.
5. **Hardware validation** — one full X-TOUCH plus one/two extenders; confirm
   fader resolution, touch notes, scribble colour SysEx and button maps.
6. **Master behaviour** — bank master, DCA master, selected-channel strip and
   transport-button presets.
