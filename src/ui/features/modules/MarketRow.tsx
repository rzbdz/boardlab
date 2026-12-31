/** One module of the market as a row: icon, name, latest version and its source, description and 安装 / 更新 / 已安装. */
import type { MarketModule, MarketModuleSourceOffer } from '../../../shared/types.ts'
import { Button, Row } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { moduleIcon, newestOffer } from './moduleHelpers.tsx'
import type { MarketRowAction } from './useMarketList.ts'

export interface MarketRowProps {
  item: MarketModule
  /** The source a single install or update uses. */
  offer: MarketModuleSourceOffer
  action: MarketRowAction
  busy: boolean
  /** 安装 or 更新; for a module several sources offer, opens the source picker. */
  onInstall: () => void
}

export const MarketRow = overridable('MarketRow', function MarketRow({ item, action, busy, onInstall }: MarketRowProps) {
  return (
    <Row className="mod-row" data-market-id={item.id}>
      <span className="module-icon">{moduleIcon(item.category, item)}</span>
      <div className="mod-row-main">
        <div className="mod-row-title-line">
          <span className="mod-row-name">{item.name}</span>
          <span className="mod-row-ver mono">v{item.latestVersion}</span>
          <span className="mod-row-source">来源：{newestOffer(item.sources).sourceName}</span>
        </div>
        <div className="mod-row-desc">{item.description || '暂无说明。'}</div>
      </div>
      <div className="mod-row-actions">
        {action === 'install' ? (
          <Button variant="primary" disabled={busy} onClick={onInstall}>
            安装
          </Button>
        ) : action === 'update' ? (
          <Button variant="primary" disabled={busy} onClick={onInstall}>
            更新
          </Button>
        ) : (
          <Button disabled>已安装</Button>
        )}
      </div>
    </Row>
  )
})
