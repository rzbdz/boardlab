/** Build the boards CLI (which also runs boardd), its client library and the web page into dist/. */
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { chmod, copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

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

/**
 * The packages a frontend module shares with the page through the import map in index.html. Each gets an ES module
 * that re-exports it by name: esbuild cannot list the names of a CommonJS module for `export *`, so they are read
 * from the package here.
 */
const SHARED = { react: 'vendor/react', 'react-dom': 'vendor/react-dom', 'react-dom/client': 'vendor/react-dom-client', 'react/jsx-runtime': 'vendor/react-jsx-runtime' }

function sharedModule(specifier) {
  const env = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  const names = Object.keys(createRequire(import.meta.url)(specifier)).filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name))
  if (env === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = env
  return `import shared from ${JSON.stringify(specifier)}\nexport default shared\nexport const { ${names.join(', ')} } = shared\n`
}

const sharedModules = {
  name: 'shared-modules',
  setup(build) {
    build.onResolve({ filter: /^shared:/ }, args => ({ path: args.path.slice('shared:'.length), namespace: 'shared' }))
    build.onLoad({ filter: /.*/, namespace: 'shared' }, args => ({ contents: sharedModule(args.path), resolveDir: process.cwd(), loader: 'js' }))
  },
}

const simpleUi = 'dist/builtin/simple-ui'
const uiDir = `${simpleUi}/ui`
// Chunk names change with their content, so the last build's would pile up.
await rm(uiDir, { recursive: true, force: true })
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
// The page, `boardlab/ui` and the shared packages split into common chunks, so a module's entry gets the page's one React
// and the same components and overrides.
await build({
  entryPoints: {
    main: 'src/ui/main.tsx',
    sdk: 'src/ui/frontend/sdk.ts',
    ...Object.fromEntries(Object.entries(SHARED).map(([specifier, out]) => [out, `shared:${specifier}`])),
  },
  outdir: uiDir,
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [sharedModules],
})
await copyFile('src/ui/index.html', `${uiDir}/index.html`)
await copyDir('src/ui/styles', `${uiDir}/styles`)
await copyDir('src/ui/fonts', `${uiDir}/fonts`)
await copyDir('src/ui/assets', `${uiDir}/assets`)
// The Modern workbench frontend (the better-boardlab Modern build) ships beside SimpleUI as a second built-in frontend.
await cp('builtin/modern', 'dist/builtin/modern', { recursive: true })
console.log('Built the boards CLI, its client and the web page.')
