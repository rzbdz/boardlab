import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Tests import `boardlab/ui` as a frontend module does; it is the page's own sdk, not a build.
  resolve: { alias: { 'boardlab/ui': fileURLToPath(new URL('./src/ui/frontend/sdk.ts', import.meta.url)) } },
  test: { include: ['tests/**/*.spec.ts'] },
})
