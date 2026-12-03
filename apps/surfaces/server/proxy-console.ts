import type { ParamArg, ParamEntry, Role } from '../../../packages/core/xremote.ts'
import type { SurfaceConsole } from './engine.ts'
import type { XRemoteProxy } from '../../proxy/server/proxy.ts'

/**
 * Surface-facing adapter for the Xremote proxy. Reads come from the mirrored
 * parameter store; writes go through the same role policy as every other
 * client, so a surface cannot change settings unless its role allows it.
 */
export class ProxySurfaceConsole implements SurfaceConsole {
  private readonly proxy: XRemoteProxy
  private readonly role: Role
  private readonly onError?: (message: string) => void

  constructor(
    proxy: XRemoteProxy,
    role: Role = 'operator',
    onError?: (message: string) => void,
  ) {
    this.proxy = proxy
    this.role = role
    this.onError = onError
  }

  get(address: string): ParamArg[] | undefined {
    return this.proxy.getParam(address)
  }

  write(address: string, args: ParamArg[]): void {
    void this.proxy
      .execute(this.role, address, args, false)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        this.onError?.(`${address}: ${message}`)
      })
  }

  subscribe(handler: (entry: ParamEntry) => void): () => void {
    return this.proxy.subscribeParam(handler)
  }
}
