import { describe, expect, it } from 'vitest'
import type { MarketModule, ModuleInfo } from '../src/shared/types.ts'
import { filterInstalledModules, filterMarketModules } from '../src/ui/features/modules/moduleDiscovery.ts'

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
})
