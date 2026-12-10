/** Build the boards CLI (which also runs boardd), its client library and the web page into dist/. */
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'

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

await mkdir('dist/ui', { recursive: true })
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
await build({ entryPoints: ['src/ui/main.tsx'], outfile: 'dist/ui/main.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, sourcemap: true, define: { 'process.env.NODE_ENV': '"production"' } })
await copyFile('src/ui/index.html', 'dist/ui/index.html')
await copyDir('src/ui/styles', 'dist/ui/styles')
await copyDir('src/ui/fonts', 'dist/ui/fonts')
console.log('Built the boards CLI, its client and the web page.')
