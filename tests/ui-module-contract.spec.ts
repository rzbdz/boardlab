import { describe, expect, it } from 'vitest'
import { moduleContext } from '../src/ui/app/moduleContext.ts'

describe('module-host UI context', () => {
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
