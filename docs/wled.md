# WLED and LedFx

Mixer Maestro can drive WLED strips from a selected mixer meter, and can be
combined with LedFx for audio-reactive effects.

## Direct WLED meter output

The Proxy owns the meter stream and can send a selected source to WLED. This is
the right choice when the LEDs should follow a **channel, bus, main or FX meter**
without needing an audio path.

Configure it in **Proxy → WLED output** or via `mixer-maestro.config.json`:

```json
{
  "wled": {
    "enabled": true,
    "protocol": "ddp",
    "host": "192.168.1.50",
    "leds": 120,
    "sources": [
      { "kind": "channel", "index": 1 },
      { "kind": "bus", "index": 2 },
      { "kind": "main", "index": 2 }
    ],
    "selection": "priority",
    "thresholdDb": -50,
    "minDb": -60,
    "maxDb": 0,
    "style": "bar",
    "gradient": ["#00d26a", "#ffd166", "#ff4d4d"],
    "gamma": 2.2,
    "fps": 30,
    "reverse": false,
    "timeout": 2,
    "universe": 1
  }
}
```

### Sources and priority

`channel`, `bus`, `main` and `fx` sources are supported.

- `channel` / `bus` / `fx`: 1-based index.
- `main`: `0` = L, `1` = R, `2` = ST, `3` = M.
- `selection: "priority"`: the first source in the list whose level is above
  `thresholdDb` wins. If none is active, the first source is displayed.
- `selection: "loudest"`: the highest level wins.
- Reorder the list to change priority. This is useful when you want a vocal
  channel to take over the LEDs, then fall back to a bus or playback.

### Styles

- `bar`: a VU bar using the gradient from bottom to top, with a white peak dot.
- `solid`: the whole strip changes colour and brightness with the level.
- `dot`: a single moving dot with a peak marker.

`reverse` flips the LED order. `gamma` adjusts the low-level response.

### Transports

| Protocol | Port | Notes |
| --- | --- | --- |
| `drgb` | 21324 | Simplest. Automatically uses DNRGB chunks above 490 LEDs. |
| `dnrgb` | 21324 | Explicit chunked realtime. |
| `ddp` | 4048 | Recommended for large strips and the protocol LedFx uses. |
| `e131` | 5568 | sACN multicast, 170 RGB LEDs per universe. |
| `artnet` | 6454 | Art-Net unicast, 170 RGB LEDs per universe. |

For DRGB/DNRGB, enable **Realtime UDP** in WLED's Sync settings. For DDP,
enable **DDP**; for E1.31/Art-Net, enable the matching input. WLED realtime mode
temporarily overrides effects and disables the WLED web UI until the timeout
expires.

`POST /proxy/api/wled/test` sends a short test pattern. `GET/PUT
/proxy/api/wled` reads and updates the configuration (admin only).

## LedFx

LedFx consumes **audio**, not mixer meter values. It is the better choice for
spectrum, beat and other audio-reactive effects.

### Route a channel to LedFx

1. Route the selected mixer channel to the host running LedFx using USB, Dante,
   an audio interface, or a virtual audio device.
2. In LedFx **Settings → Audio**, select that input device.
3. Add the WLED strip in LedFx as a **DDP device** (preferred; port 4048) or as
   a UDP device (port 21324, data prefix `02`).
4. Choose a LedFx effect or virtual.

The channel selection happens at the mixer/audio-interface routing stage, not in
the Mixer Maestro WLED source list. LedFx has an API for effects and brightness,
but it does not accept per-frame meter values as an audio source.

### Combine both

Use the direct WLED meter output for a VU bar on one strip or segment, and LedFx
for ambient audio-reactive effects on another. Do not drive the same pixels from
both; WLED realtime has one active source at a time.

### Mixer meter vs audio

| Goal | Use |
| --- | --- |
| LED bar follows channel 1 level | Direct WLED meter output |
| Select channel/bus/main/FX from the UI | Direct WLED meter output |
| Spectrum, beat detection, rich effects | Route channel audio to LedFx |
| No audio interface/Dante path | Direct WLED meter output |

## Limitations

- WLED realtime output overrides WLED effects while active.
- UDP over Wi-Fi can drop frames; keep the WLED controller and host on a stable
  network.
- E1.31 is multicast; Art-Net is sent unicast to the configured host.
- Meter mapping is X32/M32-first. X-Air support is experimental and depends on
  the model's meter layout.
