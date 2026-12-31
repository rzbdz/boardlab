/** State of the source picker: which source and which version of a module several sources offer. */
import { useState } from 'react'
import { boundOffer, newestOffer } from '../../../shared/market.ts'
import type { MarketModule, MarketModuleSourceOffer } from '../../../shared/types.ts'
import { formatFriendlyDateTime, type MenuItem } from '../../components/index.ts'

export interface SourcePickerModel {
  /** The offer chosen, at first the installed module's own source, else the newest offer. */
  activeOffer: MarketModuleSourceOffer
  /** The version chosen, at first the chosen source's latest. */
  version: string
  /** Chooses a source and its latest version. */
  chooseSource: (sourceId: string) => void
  /** The versions of the chosen source, for the 目标版本 menu. */
  versionItems: MenuItem[]
  /** 安装, or 更新 for an installed module. */
  actionLabel: string
}

export function useSourcePicker(module: MarketModule): SourcePickerModel {
  const [selectedSourceId, setSelectedSourceId] = useState(
    (boundOffer(module.sources, module.installed?.sourceId) ?? newestOffer(module.sources)).sourceId,
  )
  const activeOffer = module.sources.find(s => s.sourceId === selectedSourceId) ?? module.sources[0]!
  const [version, setVersion] = useState(activeOffer.latestVersion)

  const chooseSource = (sourceId: string) => {
    setSelectedSourceId(sourceId)
    const next = module.sources.find(s => s.sourceId === sourceId)
    if (next) setVersion(next.latestVersion)
  }

  const versionItems: MenuItem[] = activeOffer.versions.map(v => ({
    label: `v${v.version}${v.publishedAt ? `，${formatFriendlyDateTime(v.publishedAt)}` : ''}`,
    checked: v.version === version,
    onSelect: () => setVersion(v.version),
  }))

  return { activeOffer, version, chooseSource, versionItems, actionLabel: module.installed ? '更新' : '安装' }
}
