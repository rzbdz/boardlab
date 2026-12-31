import './helpers/ui-dom.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as components from '../src/ui/frontend/components.ts'
import { builtin, overridableNames } from '../src/ui/frontend/overridable.tsx'
import * as sdk from '../src/ui/frontend/sdk.ts'

const UI = 'src/ui'

/**
 * Components a frontend cannot override, by file and name ('*' for the whole file):
 * - App is the host: state, events, routing and theme; Shell is its overridable frame.
 * - OverrideBoundary is the mechanism itself.
 * - ModuleRequestBanner.tsx is being changed elsewhere at the same time; it is wrapped once that has landed.
 */
const EXCEPTIONS = new Set(['app/App.tsx:App', 'frontend/overridable.tsx:OverrideBoundary', 'app/ModuleRequestBanner.tsx:*'])

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return tsxFiles(path)
    return entry.name.endsWith('.tsx') ? [path] : []
  })
}

/** Top-level PascalCase functions, consts and classes, and whether each is created by overridable under its own name. */
function declaredComponents(): Array<{ where: string, name: string, wrapped: boolean }> {
  return tsxFiles(UI).flatMap(path => {
    const file = relative(UI, path)
    return readFileSync(path, 'utf8').split('\n').flatMap(line => {
      const match = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Z][a-z][A-Za-z0-9]*)\b/.exec(line)
      if (!match) return []
      const name = match[1]!
      const wrapped = line.startsWith(`export const ${name} = overridable('${name}', `)
      return [{ where: file, name, wrapped }]
    })
  }).filter(({ where, name }) => !EXCEPTIONS.has(`${where}:${name}`) && !EXCEPTIONS.has(`${where}:*`))
}

describe('every component of the page is overridable', () => {
  const declared = declaredComponents()

  it('creates each component with overridable under its own name', () => {
    expect(declared.length).toBeGreaterThan(80)
    expect(declared.filter(item => !item.wrapped).map(item => `${item.where}: ${item.name}`)).toEqual([])
  })

  it('registers each name once and exports each component from components.ts and boardlab/ui under it', () => {
    const names = declared.map(item => item.name).sort()
    expect(new Set(names).size).toBe(names.length)
    expect([...overridableNames()].sort()).toEqual(names)
    expect(Object.keys(components).sort()).toEqual(names)
    for (const name of names) {
      const component = (components as Record<string, unknown>)[name] as { displayName?: string }
      expect(component.displayName, name).toBe(name)
      expect(builtin(component as never), name).not.toBe(component)
      expect((sdk as Record<string, unknown>)[name], name).toBe(component)
    }
  })

  it('keeps the shared packages and boardlab/ui in the import map before any module script', () => {
    const html = readFileSync(join(UI, 'index.html'), 'utf8')
    const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)
    expect(map).not.toBeNull()
    expect(html.indexOf('type="importmap"')).toBeLessThan(html.indexOf('type="module"'))
    const imports = JSON.parse(map![1]!).imports as Record<string, string>
    expect(Object.keys(imports).sort()).toEqual(['boardlab/ui', 'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'])
    for (const address of Object.values(imports)) expect(address).toMatch(/^\.\/[a-z/-]+\.js$/)
    const build = readFileSync('scripts/build.mjs', 'utf8')
    for (const [specifier, address] of Object.entries(imports)) {
      if (specifier === 'boardlab/ui') expect(build).toContain("sdk: 'src/ui/frontend/sdk.ts'")
      else expect(build).toMatch(new RegExp(`'?${specifier.replace(/[/-]/g, '\\$&')}'?: '${address.slice(2, -3)}'`))
    }
  })
})
