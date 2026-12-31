/** A finished scan's raw evidence behind a disclosure. */
import { Disclosure, shortenLinks } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ScanEvidenceView } from './useScanEvidence.ts'

/** `useScanEvidence(scan.id)`: the items, whether they are loading, and `onToggle` to call when shown or hidden. */
export type ScanEvidenceProps = ScanEvidenceView

export const ScanEvidence = overridable('ScanEvidence', function ScanEvidence({ items, loading, onToggle }: ScanEvidenceProps) {
  return (
    <div className="scan-evidence-wrap">
      <Disclosure summary="查看原始证据" onToggle={onToggle}>
        {loading ? (
          <div className="scan-muted">加载原始证据中…</div>
        ) : !items || items.length === 0 ? (
          <div className="scan-muted">本次扫描没有保存原始证据。</div>
        ) : (
          <div className="scan-evidence-list">
            {items.map((item, index) => (
              <div key={`${item.at}-${index}`} className="scan-evidence-item">
                <div className="scan-evidence-label">
                  {item.slot !== null ? `槽位 ${item.slot}，` : ''}{shortenLinks(item.label)}
                </div>
                <pre className="scan-evidence-pre">{item.body || '（空）'}</pre>
              </div>
            ))}
          </div>
        )}
      </Disclosure>
    </div>
  )
})
