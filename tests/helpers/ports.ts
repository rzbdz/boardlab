import { createServer } from 'node:net'

/**
 * A port the system just handed out and nobody listens on. boardd checks the Host header against its port, so a test
 * boardd cannot listen on 0; fixed or random ranges collide when suites run in parallel.
 */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, host, () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })
}
