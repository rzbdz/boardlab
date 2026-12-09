/** Build the web UI (via scripts/build.mjs) and launch the offline fake-hardware preview server. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' })

const bundleDir = mkdtempSync(join(tmpdir(), 'boardlab-preview-bundle-'))
const outfile = join(bundleDir, 'preview.mjs')
try {
  await build({
    entryPoints: ['scripts/preview-server.ts'],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    sourcemap: 'inline',
  })
  const mod = await import(pathToFileURL(outfile).href)
  rmSync(bundleDir, { recursive: true, force: true })
  await mod.main(process.argv.slice(2))
} catch (err) {
  rmSync(bundleDir, { recursive: true, force: true })
  throw err
}
