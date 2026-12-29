import { afterEach, describe, expect, it } from 'vitest'
import { appPath, frontendPath, selectedFrontend, workbenchRoot } from '../src/ui/api.ts'

const originalDocument = globalThis.document

afterEach(() => {
  Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true })
})

describe('frontend API paths', () => {
  it('keeps root deployments at /api', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/' }, configurable: true })
    expect(appPath('/api/state')).toBe('/api/state')
  })

  it('prefixes HTTP, SSE and iframe paths under a deployed workbench root', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/boardlab-mainline/' }, configurable: true })
    expect(appPath('/api/state')).toBe('/boardlab-mainline/api/state')
    expect(appPath('/api/events')).toBe('/boardlab-mainline/api/events')
    expect(appPath('/api/modules/demo/ui/index.html?theme=dark')).toBe('/boardlab-mainline/api/modules/demo/ui/index.html?theme=dark')
  })

  it('recovers the workbench root from a module iframe base URI', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/boardlab-mainline/api/modules/demo/ui/' }, configurable: true })
    expect(workbenchRoot()).toBe('/boardlab-mainline/')
    expect(appPath('/api/state')).toBe('/boardlab-mainline/api/state')
  })

  it('keeps frontend selection links under the deployed base path', () => {
    Object.defineProperty(globalThis, 'document', { value: { baseURI: 'http://boardd/boardlab-mainline/' }, configurable: true })
    expect(frontendPath('modern-workbench')).toBe('/boardlab-mainline/?frontend=modern-workbench')
    expect(frontendPath('')).toBe('/boardlab-mainline/?frontend=')
    expect(selectedFrontend('/boardlab-mainline/api/modules/modern-workbench/ui/index.html')).toBe('modern-workbench')
    expect(selectedFrontend('/boardlab-mainline/')).toBe('')
  })
})
