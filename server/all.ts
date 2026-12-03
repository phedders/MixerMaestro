/**
 * Single compiled entry point for Mixer Maestro:
 *   8091 — Proxy (and Mixer UI) + UDP proxy
 *   8090 — Flows bridge + UI
 *
 * Proxy starts first as the central service. Hiding argv[1] while importing it
 * keeps its "run as a script" guard from starting a second proxy.
 */
const argv1 = process.argv[1]
process.argv[1] = '/__mixer_maestro_embedded_entry__'
const { main: startProxy } = await import('../apps/proxy/server/index.ts')
process.argv[1] = argv1

await startProxy()
await import('../apps/flows/server.ts')
