/** Error with a code the transports map to an HTTP status. */
export type BoardErrorCode = 'not-found' | 'invalid' | 'locked' | 'forbidden' | 'conflict' | 'hardware'

export class BoardError extends Error {
  constructor(readonly code: BoardErrorCode, message: string) { super(message) }
}
