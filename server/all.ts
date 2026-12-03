/**
 * Single compiled entry point:
 *   8090 — x32-flows bridge + UI
 *   8091 — xremote-switch proxy + UI
 *
 * Both run in one Bun process. The xremote server is imported unchanged.
 * Hiding argv[1] during the dynamic import prevents its "run as a script"
 * guard from starting a second proxy inside a compiled binary.
 */
import './index.ts'

const argv1 = process.argv[1]
process.argv[1] = '/__xremote_embedded_entry__'
const { main: startXremote } = await import('./xremote/index.ts')
process.argv[1] = argv1

await startXremote()
