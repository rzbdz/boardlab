import { describe, expect, it } from 'vitest'
import type { MarketModule, ModuleInfo } from '../src/shared/types.ts'
import { categoryTabs, filterModules, installedDiscovery, marketDiscovery } from '../src/ui/features/modules/moduleDiscovery.ts'

const filterInstalledModules = (items: ModuleInfo[], query: string, category: string) => filterModules(installedDiscovery, items, query, category)
const filterMarketModules = (items: MarketModule[], query: string, category: string) => filterModules(marketDiscovery, items, query, category)

function installed(id: string, name: string, category: string, description: string, capabilities: string[] = []): ModuleInfo {
  return {
    manifest: {
      id,
      name,
      version: '1.0.0',
      category,
      description,
      entry: 'index.js',
      contracts: [],
      capabilities,
    },
    dir: `/modules/${id}`,
    enabled: true,
    running: true,
    pid: 1,
    status: 'active',
  }
}

function market(id: string, name: string, category: string, description: string, author: string, contracts: string[] = []): MarketModule {
  return {
    id,
    name,
    category,
    description,
    author,
    contracts,
    latestVersion: '1.0.0',
    sources: [],
    installed: null,
  }
}

describe('module discovery parity', () => {
  it('searches installed modules across name, id, description and capabilities', () => {
    const modules = [
      installed('serial-tools', '串口工具', 'tools', '串口诊断', ['console-backend']),
      installed('power-control', '电源控制', 'power', '控制板卡电源'),
    ]

    expect(filterInstalledModules(modules, 'console-backend', 'all').map(item => item.manifest.id)).toEqual(['serial-tools'])
    expect(filterInstalledModules(modules, 'POWER', 'all').map(item => item.manifest.id)).toEqual(['power-control'])
    expect(filterInstalledModules(modules, '', 'tools').map(item => item.manifest.id)).toEqual(['serial-tools'])
  })

  it('returns no installed modules for a non matching query so the view can show its empty state', () => {
    const modules = [installed('serial-tools', '串口工具', 'tools', '串口诊断')]

    expect(filterInstalledModules(modules, '不存在', 'all')).toEqual([])
  })

  it('searches market modules across identity, description, author and contracts', () => {
    const modules = [
      market('ha-power', '家庭电源', 'power', '智能插座控制', 'BoardLab', ['power-control']),
      market('scan-tools', '扫描工具', 'tools', '发现设备', 'Lab Team', ['scan']),
    ]

    expect(filterMarketModules(modules, 'boardlab', 'all').map(item => item.id)).toEqual(['ha-power'])
    expect(filterMarketModules(modules, 'scan', 'all').map(item => item.id)).toEqual(['scan-tools'])
    expect(filterMarketModules(modules, '', 'tools').map(item => item.id)).toEqual(['scan-tools'])
  })

  it('keeps an empty market result empty for a meaningful no results state', () => {
    expect(filterMarketModules([], '', 'all')).toEqual([])
    expect(filterMarketModules([market('scan-tools', '扫描工具', 'tools', '发现设备', 'Lab Team')], 'power', 'all')).toEqual([])
  })

  it('counts each installed category among the search matches only', () => {
    const modules = [
      installed('serial-tools', '串口工具', 'tools', '串口诊断'),
      installed('scan-tools', '扫描工具', 'tools', '发现设备'),
      installed('power-control', '电源控制', 'power', '控制板卡电源'),
    ]

    expect(categoryTabs(installedDiscovery, modules, '', 'all').tabs).toEqual([
      { key: 'all', count: 3 }, { key: 'tools', count: 2 }, { key: 'power', count: 1 },
    ])
    expect(categoryTabs(installedDiscovery, modules, '串口', 'all').tabs).toEqual([
      { key: 'all', count: 1 }, { key: 'tools', count: 1 }, { key: 'power', count: 0 },
    ])
  })

  it('counts market categories among the search matches only', () => {
    const items = [
      market('ha-power', '家庭电源', 'power', '智能插座控制', 'BoardLab'),
      market('scan-tools', '扫描工具', 'tools', '发现设备', 'Lab Team'),
      market('log-tools', '日志工具', 'tools', '保存日志', 'Lab Team'),
    ]

    expect(categoryTabs(marketDiscovery, items, 'lab team', 'all').tabs).toEqual([
      { key: 'all', count: 2 }, { key: 'power', count: 0 }, { key: 'tools', count: 2 },
    ])
  })

  it('keeps a selected category with no matches visible and selected', () => {
    const modules = [
      installed('serial-tools', '串口工具', 'tools', '串口诊断'),
      installed('power-control', '电源控制', 'power', '控制板卡电源'),
    ]

    const result = categoryTabs(installedDiscovery, modules, '串口', 'power')
    expect(result.active).toBe('power')
    expect(result.tabs).toContainEqual({ key: 'power', count: 0 })
    expect(filterInstalledModules(modules, '串口', result.active)).toEqual([])
  })

  it('falls back to all when no item has the selected category any more', () => {
    const modules = [installed('serial-tools', '串口工具', 'tools', '串口诊断')]

    expect(categoryTabs(installedDiscovery, modules, '', 'power')).toEqual({
      tabs: [{ key: 'all', count: 1 }, { key: 'tools', count: 1 }],
      active: 'all',
    })
  })
})
