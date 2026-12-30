/** Driver-neutral console session and backend types implemented by console-backend modules. */
import type { SerialAdapter } from './hardware.ts'

export interface ConsoleHello {
  alias: string
  device: string | null
  baud: number
  transport: string
}

export interface ConsoleSession {
  hello: ConsoleHello
  history: string[]
  send(data: string | Uint8Array): void
  onOutput(listener: (data: Buffer) => void): () => void
  onClose(listener: (reason: string) => void): void
  close(): void
}

export interface ConsoleBackend {
  /** `token` is the lease's gate token, so boardd's own input passes the port's input gate. */
  open(alias: string, token?: string | null): Promise<ConsoleSession>
  /** Turn the port's input gate on with this token, or off with null. */
  gate(alias: string, gate: { token: string, note: string } | null): Promise<void>
  /** Whether a console for this alias is running with a serial device bound. */
  online(alias: string): boolean
  /** Stop every running console daemon; returns the aliases that were stopped. */
  stopAll(): Promise<string[]>
  /** Start the adapter's console under `alias`, replacing whatever held the port or the name. */
  start(adapter: SerialAdapter, alias: string): Promise<string>
  /** Stop and forget the console under `alias`; nothing happens if there is none. */
  stop(alias: string): Promise<void>
}
