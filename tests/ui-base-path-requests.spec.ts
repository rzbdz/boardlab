import { afterEach, describe, expect, it } from 'vitest'
import { appPath, workbenchRoot } from '../src/ui/api.ts'

const originalDocument = globalThis.document
afterEach(() => Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true }))

describe('base-path request URLs', () => {
  it('keeps root API paths unchanged', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/' }, configurable: true })
    expect(appPath('/api/state')).toBe('/api/state')
  })
  it('prefixes API, SSE and iframe paths under a deployed root', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/boardlab-mainline/' }, configurable: true })
    expect(workbenchRoot()).toBe('/boardlab-mainline/')
    expect(appPath('/api/state')).toBe('/boardlab-mainline/api/state')
    expect(appPath('/api/events')).toBe('/boardlab-mainline/api/events')
    expect(appPath('/api/modules/demo/ui/index.html?theme=dark')).toBe('/boardlab-mainline/api/modules/demo/ui/index.html?theme=dark')
  })
})
