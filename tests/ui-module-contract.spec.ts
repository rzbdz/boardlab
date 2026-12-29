import { describe, expect, it } from 'vitest'
import { deploymentBasePath, moduleContext } from '../src/ui/app/moduleContext.ts'

describe('module-host UI context', () => {
  it('resolves deployment base paths', () => {
    expect(deploymentBasePath('/boardlab-mainline/')).toBe('/boardlab-mainline')
    expect(deploymentBasePath('/')).toBe('')
  })

  it('exposes generic host context without lease credentials', () => {
    const context = moduleContext('dark', 'user:troy', '/boardlab-mainline')
    expect(context).toEqual({
      type: 'boardlab:module-context',
      theme: 'dark',
      user: 'user:troy',
      basePath: '/boardlab-mainline',
    })
    expect(context).not.toHaveProperty('token')
    expect(context).not.toHaveProperty('lease')
  })
})
