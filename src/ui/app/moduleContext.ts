/** Generic context sent to module-hosted pages. Lease tokens never cross this boundary. */
export interface ModuleHostContext {
  type: 'boardlab:module-context'
  theme: 'light' | 'dark'
  user: string
  basePath: string
}

/** Normalize workbenchRoot for module URLs and context messages. */
export function moduleBasePath(root: string): string {
  if (root === '/') return ''
  return root.replace(/\/+$/, '')
}

export function moduleContext(theme: 'light' | 'dark', user: string, basePath = ''): ModuleHostContext {
  return { type: 'boardlab:module-context', theme, user, basePath: moduleBasePath(basePath) }
}
