/** Build the boards CLI (which also runs boardd), its client library and the web page into dist/. */
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { chmod, copyFile, cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'

function gitOut(args) {
  try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null }
  catch { return null }
}

async function copyDir(src, dst) {
  await mkdir(dst, { recursive: true })
  for (const name of await readdir(src)) {
    await copyFile(`${src}/${name}`, `${dst}/${name}`)
  }
}

const simpleUi = 'dist/builtin/simple-ui'
const uiDir = `${simpleUi}/ui`
await mkdir(uiDir, { recursive: true })
await copyFile('builtin/simple-ui/manifest.json', `${simpleUi}/manifest.json`)
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
await writeFile('dist/build-info.json', JSON.stringify({
  version: String(pkg.version || '0.0.0'),
  commit: gitOut(['rev-parse', 'HEAD']),
  shortCommit: gitOut(['rev-parse', '--short', 'HEAD']),
  tag: gitOut(['describe', '--tags', '--exact-match', 'HEAD']),
  builtAt: new Date().toISOString(),
}, null, 2) + '\n')
await build({ entryPoints: { cli: 'src/cli/main.ts', client: 'src/shared/client.ts' }, outdir: 'dist', bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', sourcemap: true, banner: { js: '#!/usr/bin/env node' } })
await chmod('dist/cli.js', 0o755)
await build({ entryPoints: ['src/ui/main.tsx'], outfile: `${uiDir}/main.js`, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, sourcemap: true, define: { 'process.env.NODE_ENV': '"production"' } })
await copyFile('src/ui/index.html', `${uiDir}/index.html`)
await copyDir('src/ui/styles', `${uiDir}/styles`)
await copyDir('src/ui/fonts', `${uiDir}/fonts`)
await copyDir('src/ui/assets', `${uiDir}/assets`)
// The Modern workbench frontend (the better-boardlab Modern build) ships beside SimpleUI as a second built-in frontend.
await cp('builtin/modern', 'dist/builtin/modern', { recursive: true })
console.log('Built the boards CLI, its client and the web page.')
