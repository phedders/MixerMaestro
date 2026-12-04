/**
 * Single compiled entry point for Mixer Maestro.
 *
 * Proxy owns the public HTTP/WebSocket port, the UDP proxy and the in-process
 * Flows bridge. Hiding argv[1] while importing it keeps its "run as a script"
 * guard from starting a second proxy.
 */
const argv1 = process.argv[1]
process.argv[1] = '/__mixer_maestro_embedded_entry__'
const { main: startProxy } = await import('../apps/proxy/server/index.ts')
process.argv[1] = argv1

await startProxy()
