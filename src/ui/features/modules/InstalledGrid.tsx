/** Installed modules view: search, category tabs and a grid of module cards; its error and empty states. */
import type { MarketModule, ModuleInfo, ModuleUpdateItem } from '../../../shared/types.ts'
import { Button, EmptyState, Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { ModuleCard } from './ModuleCard.tsx'
import { ModuleFilterBar, NoMatches } from './ModuleFilter.tsx'
import { useInstalledGrid } from './useInstalledGrid.ts'

export interface InstalledModulesErrorProps {
  /** Why the installed modules could not be read. */
  error: string
  retrying: boolean
  onRetry: () => void
}

export const InstalledModulesError = overridable('InstalledModulesError', function InstalledModulesError({ error, retrying, onRetry }: InstalledModulesErrorProps) {
  return (
    <Panel>
      <div role="alert">
        <EmptyState
          title="无法读取已安装的模块"
          description={error}
          action={<Button disabled={retrying} onClick={onRetry}>{retrying ? '加载中…' : '重试'}</Button>}
        />
      </div>
    </Panel>
  )
})

export interface InstalledModulesEmptyProps {
  onOpenMarket: () => void
  /** Opens 本地安装. */
  onOpenLocal: () => void
}

export const InstalledModulesEmpty = overridable('InstalledModulesEmpty', function InstalledModulesEmpty({ onOpenMarket, onOpenLocal }: InstalledModulesEmptyProps) {
  return (
    <Panel>
      <EmptyState
        title="还没有已安装的模块"
        description="可以从模块市场安装，或通过本地安装接入本机模块目录。"
        action={(
          <div className="mod-empty-actions">
            <Button variant="primary" onClick={onOpenMarket}>去模块市场</Button>
            <Button onClick={onOpenLocal}>本地安装</Button>
          </div>
        )}
      />
    </Panel>
  )
})

export interface InstalledGridProps {
  modules: ModuleInfo[]
  market: MarketModule[]
  /** Every module update boardd knows of by module id, ignored ones included. */
  updateById: Map<string, ModuleUpdateItem>
  /** Opens the sheet of the module with this id. */
  onSelect: (id: string) => void
  onOpenMarket: () => void
  onOpenLocal: () => void
  /** Reads the modules again after a change. */
  onReload: () => Promise<void>
}

export const InstalledGrid = overridable('InstalledGrid', function InstalledGrid({
  modules,
  market,
  updateById,
  onSelect,
  onOpenMarket,
  onOpenLocal,
  onReload,
}: InstalledGridProps) {
  const grid = useInstalledGrid({ modules, market, updateById, onReload })

  if (grid.modulesError !== null) {
    return <InstalledModulesError error={grid.modulesError} retrying={grid.retrying} onRetry={() => void grid.retry()} />
  }

  if (modules.length === 0) {
    return <InstalledModulesEmpty onOpenMarket={onOpenMarket} onOpenLocal={onOpenLocal} />
  }

  return (
    <div className="stack-16">
      <ModuleFilterBar
        filter={grid.filter}
        searchLabel="搜索已安装模块"
        tabsLabel="按分类筛选已安装模块"
        placeholder="搜索已安装模块名称、说明或契约…"
      />

      {grid.cards.length === 0 ? (
        <NoMatches title="没有匹配的已安装模块" onReset={grid.filter.reset} />
      ) : (
        <div className="module-grid">
          {grid.cards.map(card => (
            <ModuleCard
              key={card.module.manifest.id}
              module={card.module}
              update={card.update}
              localBadge={card.localBadge}
              busy={grid.busy}
              onOpen={() => onSelect(card.module.manifest.id)}
              onToggle={enabled => grid.toggle(card.module, enabled)}
            />
          ))}
        </div>
      )}
    </div>
  )
})
