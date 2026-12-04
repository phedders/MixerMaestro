# Mixer families

Mixer Maestro now has a mixer-adapter layer instead of treating every console as
an X32. The existing pages, policy rules, parameter store and graph still speak a
canonical X32-shaped address set; each adapter translates between that set and
the console's native transport.

## Selecting a mixer

Set `mixer` in `mixer-maestro.config.json`, or `MIXER_MAESTRO_MIXER`:

```json
{
  "mixer": "x32",
  "desk": "192.168.1.100:10023"
}
```

| Value | Console | Default port | Transport | Status |
| --- | --- | --- | --- | --- |
| `x32` | Behringer X32 / Midas M32 | 10023 | OSC/UDP | stable |
| `wing` | Behringer WING / WING Rack / Compact | 2223 | OSC/UDP | experimental |
| `sq` | Allen & Heath SQ-5 / SQ-6 / SQ-7 | 51325 | MIDI/TCP | experimental |

If the desk address has no port, the family default is used. Existing X32
configs behave exactly as before.

## Framework

- `packages/core/mixers.ts` defines the mixer profiles, family counts,
  capabilities and default ports.
- `apps/proxy/server/mixer-adapter.ts` defines the adapter boundary:
  - refresh plan (native addresses to query)
  - native → canonical translation
  - canonical → native writes/queries
  - identity parsing, subscription and health paths.
- Canonical addresses are the existing X32-style paths:
  `/ch/01/mix/fader`, `/bus/03/mix/on`, `/mtx/01/mix/02/level`, etc.
- The Proxy stores only canonical values, so policy checks, Mixer, Flows,
  Surfaces and external clients continue to work unchanged.
- Unsupported canonical paths return a clear “not supported by the … adapter”
  error instead of writing an address the console does not understand.

## Behringer WING

The WING adapter uses native OSC:

- identity: `/?`
- subscriptions: `/%<localPort>/*s~`, renewed periodically
- fader/level values are dB on the wire, with `-144` meaning −∞
- native mute is `1 = muted`
- pan is `-100…+100`
- names and colours are native `/name` and `/col`
- channel/aux sends use `/send/<bus>/lvl|on`
- bus/main matrix sends use `/send/MX<n>/lvl|on`

The adapter converts these to the canonical X32-shaped store. Basic channel,
AUX, bus, matrix, DCA and main fader/mute/name/colour/pan and bus/matrix sends
are implemented.

Current WING limitations:

- metering is not wired yet
- advanced processor pages still target X32 parameter paths
- the existing Mixer page is still X32-width and shows the first 32 input
  channels; WING channels 33–40 are mirrored in the store but not yet exposed
- WING OSC Remote Lock must be off (`Setup → Remote → Remote Lock`)

## Allen & Heath SQ

The SQ adapter uses MIDI over TCP on port `51325` (MIDI channel 1 by default).
It drains the initial state burst before writing, then uses NRPN level, mute and
pan parameters.

Implemented mappings:

- channel fader, mute and pan
- DCA fader and mute
- 14-bit NRPN get/set and response decoding
- mixer-level canonical level conversion using the published linear-taper
  reference points

Current SQ limitations:

- names are not available in this MIDI profile, so strips fall back to `Ch NN`
- EQ, gate, dynamics, sends, scenes and metering are not yet mapped
- the SQ must use **Linear Taper** for NRPN fader law to match the conversion
- the existing Mixer page shows the first 32 of 48 input channels

## Hardware test uploads

These drivers were written without physical consoles. When uploading a build for
testers, ask for:

1. Mixer model and firmware version.
2. The redacted `mixer-maestro.config.json` (remove `sessionSecret` and tokens).
3. The startup log and the browser console/network errors.
4. For WING: whether `/?` and a single `/ch/1/fdr` query return replies, plus a
   packet capture if available.
5. For SQ: the MIDI channel setting, NRPN fader law, and a capture of the initial
   TCP burst plus one fader/mute change.
6. Whether fader, mute, name and meter feedback move in the correct direction and
   match the console display.

Use the virtual/mock tests locally first; they cover the adapters, WING OSC
identity/subscription path and SQ NRPN framing without hardware.
