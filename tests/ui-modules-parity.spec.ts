import { afterEach, describe, expect, it } from 'vitest'
import { button, cleanup, click, fakeDocument, findAll, h, press, render, stubFetch, textOf, typeInto, type FakeElement } from './helpers/ui-dom.ts'
import type { MarketModule, ModuleInfo } from '../src/shared/types.ts'
import { InstalledGrid } from '../src/ui/features/modules/InstalledGrid.tsx'
import { MarketList } from '../src/ui/features/modules/MarketList.tsx'
import { SourcePickerDialog } from '../src/ui/features/modules/SourcePickerDialog.tsx'
import { installedModuleView } from '../src/ui/features/modules/useInstalledGrid.ts'
import { marketModuleView } from '../src/ui/features/modules/useMarketList.ts'
import { moduleCategoryLabel } from '../src/ui/features/modules/moduleHelpers.tsx'
import { inShell } from './helpers/ui-shell.ts'

afterEach(cleanup)

function installed(id: string, category: string, description: string, extra: { contracts?: string[], capabilities?: string[] } = {}): ModuleInfo {
  return {
    manifest: { id, name: id, version: '1.0.0', category, description, entry: 'index.js', contracts: extra.contracts ?? [], capabilities: extra.capabilities ?? [] },
    dir: `/modules/${id}`, enabled: true, running: true, pid: 1, status: 'active',
  }
}

function market(id: string, category: string, description: string, author: string, contracts: string[] = []): MarketModule {
  return { id, name: id, category, description, author, contracts, latestVersion: '1.0.0', installed: null,
    sources: [{ sourceId: 'official', sourceName: '官方', builtin: true, latestVersion: '1.0.0', versions: [] }] }
}

const INSTALLED = [
  installed('serial-tools', 'tools', '串口诊断', { capabilities: ['console-backend'] }),
  installed('scan-tools', 'tools', '发现设备'),
  installed('power-control', 'power', '控制板卡电源', { contracts: ['lab.power@1'] }),
]

const MARKET = [
  market('ha-power', 'power', '智能插座控制', 'BoardLab', ['lab.power@1']),
  market('scan-tools', 'tools', '发现设备', 'Lab Team', ['lab.scan@1']),
  market('log-tools', 'tools', '保存日志', 'Lab Team'),
]

const shown = (attribute: string) => findAll(fakeDocument.body, element => element.getAttribute(attribute) !== null)
  .map(element => element.getAttribute(attribute))
const searchBox = (label: string) => findAll(fakeDocument.body, element => element.nodeName === 'INPUT' && element.getAttribute('aria-label') === label)[0]!
function categoryTabs(label: string): FakeElement[] {
  const [list] = findAll(fakeDocument.body, element => element.getAttribute('aria-label') === label)
  return list ? findAll(list, element => element.getAttribute('role') === 'tab') : []
}
const counts = (label: string) => categoryTabs(label).map(tab => [textOf(tab.childNodes[0]!), textOf(tab.childNodes[1]!)])
const pageText = () => textOf(fakeDocument.body)

async function renderInstalled() {
  stubFetch(() => ({}))
  const grid = (modules: ModuleInfo[]) => inShell(h(InstalledGrid, {
    modules, market: [], updateById: new Map(),
    onSelect: () => {}, onOpenMarket: () => {}, onOpenLocal: () => {}, onReload: async () => {},
  }))
  const { rerender } = await render(grid(INSTALLED))
  return (modules: ModuleInfo[]) => rerender(grid(modules))
}

async function renderMarket() {
  stubFetch(() => ({}))
  await render(inShell(h(MarketList, { market: MARKET, loading: false, onPickSource: () => {}, onOpenSources: () => {}, onReload: async () => {} })))
}

const TOOLS = moduleCategoryLabel('tools')
const POWER = moduleCategoryLabel('power')
const ALL = moduleCategoryLabel('all')

describe('installed modules list', () => {
  it('shows the modules matching the search in name, description, contracts and capabilities, with counts', async () => {
    await renderInstalled()
    const tabs = '按分类筛选已安装模块'
    expect(shown('data-module-id')).toEqual(['serial-tools', 'scan-tools', 'power-control'])
    expect(counts(tabs)).toEqual([[ALL, '3'], [TOOLS, '2'], [POWER, '1']])

    await typeInto(searchBox('搜索已安装模块'), 'console-backend')
    expect(shown('data-module-id')).toEqual(['serial-tools'])
    expect(counts(tabs)).toEqual([[ALL, '1'], [TOOLS, '1'], [POWER, '0']])

    await typeInto(searchBox('搜索已安装模块'), 'LAB.POWER')
    expect(shown('data-module-id')).toEqual(['power-control'])

    await typeInto(searchBox('搜索已安装模块'), '不存在')
    expect(shown('data-module-id')).toEqual([])
    expect(pageText()).toContain('没有匹配的已安装模块')
  })

  it('keeps a selected category with no matches selected, and shows only that category', async () => {
    await renderInstalled()
    const tabs = '按分类筛选已安装模块'
    await click(categoryTabs(tabs)[2]!)
    expect(shown('data-module-id')).toEqual(['power-control'])
    await typeInto(searchBox('搜索已安装模块'), '串口')
    expect(shown('data-module-id')).toEqual([])
    expect(categoryTabs(tabs)[2]!.getAttribute('aria-selected')).toBe('true')
    expect(counts(tabs)[2]).toEqual([POWER, '0'])
  })

  it('falls back to all modules when the selected category has none left', async () => {
    const update = await renderInstalled()
    const tabs = '按分类筛选已安装模块'
    await click(categoryTabs(tabs)[2]!)
    expect(shown('data-module-id')).toEqual(['power-control'])
    await update(INSTALLED.filter(mod => mod.manifest.category !== 'power'))
    expect(shown('data-module-id')).toEqual(['serial-tools', 'scan-tools'])
    expect(counts(tabs)).toEqual([[ALL, '2'], [TOOLS, '2']])
    expect(categoryTabs(tabs)[0]!.getAttribute('aria-selected')).toBe('true')
  })
})

describe('module market list', () => {
  it('shows the modules matching the search in identity, author and contracts, with counts', async () => {
    await renderMarket()
    const tabs = '按分类筛选模块市场'
    expect(shown('data-market-id')).toEqual(['ha-power', 'scan-tools', 'log-tools'])

    await typeInto(searchBox('搜索模块市场'), 'lab team')
    expect(shown('data-market-id')).toEqual(['scan-tools', 'log-tools'])
    expect(counts(tabs)).toEqual([[ALL, '2'], [POWER, '0'], [TOOLS, '2']])

    await typeInto(searchBox('搜索模块市场'), 'lab.scan@1')
    expect(shown('data-market-id')).toEqual(['scan-tools'])

    await typeInto(searchBox('搜索模块市场'), '不存在')
    expect(shown('data-market-id')).toEqual([])
    expect(pageText()).toContain('没有匹配的模块')
  })

  it('shows only the selected category', async () => {
    await renderMarket()
    await click(categoryTabs('按分类筛选模块市场')[1]!)
    expect(shown('data-market-id')).toEqual(['ha-power'])
  })
})

describe('installed module cards', () => {
  it('open with Enter or Space pressed on the card, and leave the keys on the switch to the switch', async () => {
    stubFetch(() => ({}))
    const selected: string[] = []
    await render(inShell(h(InstalledGrid, {
      modules: INSTALLED, market: [], updateById: new Map(),
      onSelect: id => { selected.push(id) }, onOpenMarket: () => {}, onOpenLocal: () => {}, onReload: async () => {},
    })))
    const [card] = findAll(fakeDocument.body, element => element.getAttribute('data-module-id') === 'scan-tools')
    const [toggle] = findAll(card!, element => element.getAttribute('role') === 'switch')
    for (const key of ['Enter', ' ']) {
      const event = await press(toggle!, key)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(selected).toEqual([])
    for (const key of ['Enter', ' ']) {
      const event = await press(card!, key)
      expect(event.defaultPrevented).toBe(true)
    }
    expect(selected).toEqual(['scan-tools', 'scan-tools'])
  })
})

describe('market views and source name', () => {
  const offer = (sourceId: string, sourceName: string, latestVersion: string) => ({
    sourceId, sourceName, builtin: false, latestVersion, versions: [],
  })
  const item = (sources: MarketModule['sources'], installed: MarketModule['installed']): MarketModule => ({
    id: 'demo', name: 'demo', category: 'tools', contracts: [], latestVersion: sources[0]!.latestVersion, sources, installed,
  })

  it('offers an update only when the offer is newer than the installed version', () => {
    const older = [offer('official', '官方', '0.9.0')]
    const same = [offer('official', '官方', '1.0.0')]
    const installed = (version: string) => ({ version, sourceId: 'official', sourceName: '官方', installKind: 'registry' as const, enabled: true })
    expect(marketModuleView(item(older, installed('1.0.0'))).action).toBe('installed')
    expect(marketModuleView(item(same, installed('1.0.0-rc.1'))).action).toBe('update')
    expect(marketModuleView(item(same, installed('1.0.0'))).action).toBe('installed')
  })

  it('suggests the newest offer when the module was not installed from a source', () => {
    const sources = [offer('official', '官方', '1.2.0'), offer('team', '团队', '1.10.0'), offer('nightly', '每日', '1.9.0')]
    const view = marketModuleView(item(sources, { version: '1.0.0', sourceId: null, sourceName: null, installKind: 'local-copy', enabled: true }))
    expect(view.offer.sourceId).toBe('team')
    expect(view.action).toBe('update')
    expect(marketModuleView(item(sources, null)).offer.sourceId).toBe('team')
  })

  it('keeps the installed module on its own source even when another source offers a newer version', () => {
    const sources = [offer('official', '官方', '1.0.0'), offer('team', '团队', '2.0.0')]
    const view = marketModuleView(item(sources, { version: '1.0.0', sourceId: 'official', sourceName: '官方', installKind: 'registry', enabled: true }))
    expect(view.offer.sourceId).toBe('official')
    expect(view.action).toBe('installed')
  })

  it('shows the source name in the row', async () => {
    await renderMarket()
    expect(pageText()).toContain('来源：官方')
  })

  it('names the source of the version the row shows, also for a module installed from another source', async () => {
    const sources = [offer('official', '官方', '1.0.0'), offer('team', '团队', '2.0.0')]
    const fromOfficial = { ...item(sources, { version: '1.0.0', sourceId: 'official', sourceName: '官方', installKind: 'registry', enabled: true }), latestVersion: '2.0.0' }
    stubFetch(() => ({}))
    await render(inShell(h(MarketList, { market: [fromOfficial], loading: false, onPickSource: () => {}, onOpenSources: () => {}, onReload: async () => {} })))
    expect(pageText()).toContain('v2.0.0来源：团队')
    expect(pageText()).not.toContain('来源：官方')
  })

  it('preselects in the source picker the source the row offers', async () => {
    const sources = [offer('official', '官方', '1.2.0'), offer('team', '团队', '1.10.0')]
    const picked: string[] = []
    const onInstall = async (sourceId: string, version: string) => { picked.push(`${sourceId}@${version}`) }
    await render(h(SourcePickerDialog, { module: item(sources, null), onClose: () => {}, onInstall }))
    await click(button('安装 v1.10.0'))
    cleanup()
    const fromOfficial = item(sources, { version: '1.0.0', sourceId: 'official', sourceName: '官方', installKind: 'registry', enabled: true })
    await render(h(SourcePickerDialog, { module: fromOfficial, onClose: () => {}, onInstall }))
    await click(button('更新 v1.2.0'))
    expect(picked).toEqual(['team@1.10.0', 'official@1.2.0'])
  })

  it('shows no update on the card of a module installed at a version newer than the market', () => {
    const sources = [offer('official', '官方', '1.2.0'), offer('team', '团队', '1.10.0')]
    const local = { ...installed('demo', 'tools', ''), installKind: 'local-copy' as const, installedVersion: '2.0.0', sourceId: null }
    const marketById = new Map([['demo', item(sources, null)]])
    expect(installedModuleView(local, marketById, new Map()).update).toBeNull()
    expect(installedModuleView({ ...local, installedVersion: '1.9.0' }, marketById, new Map()).update?.sourceId).toBe('team')
  })
})
