/** Failures the kernel itself raises, each with the code a gateway maps to an error response. */
export type KernelErrorCode = 'unsupported' | 'invalid' | 'locked' | 'cancelled' | 'conflict' | 'not-found' | 'failed'

export class KernelError extends Error {
  constructor(readonly code: KernelErrorCode, message: string) {
    super(message)
    this.name = 'KernelError'
  }
}
