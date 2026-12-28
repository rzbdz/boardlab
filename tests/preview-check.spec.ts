import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const runPreviewCheck = promisify(execFile)

let server: Server
let baseUrl: string

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url?.split('?')[0]
    if (path === '/' || path === '/mcp' || path?.startsWith('/boardlab-mainline/') || path === '/main.js' || path === '/styles/base.css' || path === '/api/state') {
      response.writeHead(200, { 'Content-Type': path === '/mcp' ? 'application/json' : 'text/plain' })
      response.end('{}')
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})

afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })

describe('preview smoke checks', () => {
  it('checks the mounted root and base-path asset/API surface', async () => {
    const rootResult = await runPreviewCheck(process.execPath, ['scripts/preview-check.mjs', baseUrl])
    const mountedResult = await runPreviewCheck(process.execPath, ['scripts/preview-check.mjs', baseUrl, '/boardlab-mainline'])
    const root = JSON.parse(rootResult.stdout) as Array<{ status: number }>
    const mounted = JSON.parse(mountedResult.stdout) as Array<{ status: number }>
    expect(root).toHaveLength(5)
    expect(mounted).toHaveLength(5)
    expect([...root, ...mounted].every(item => item.status === 200)).toBe(true)
  })
})
