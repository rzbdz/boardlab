/** Leases and Scans sub-views for temporary History page. */
import { useMemo, useState } from 'react'
import type { Lease, Scan, ScanRow } from '../../../shared/types.ts'
import { formatDuration, formatTime, shortHolder, shortLink } from '../../components/index.ts'
import { LEASE_STATUS, SCAN_STATUS } from './historyMeta.ts'

function ScanRows({ rows }: { rows: ScanRow[] }) {
  if (!rows.length) return null
  return (
    <ul className="result">
      {rows.map(row => (
        <li key={row.slot}>
          <div className="result-head">
            <span className="slot-tag">槽位 {row.slot}</span>
            <b>{row.chips.find(chip => chip.product)?.product ?? (row.chips.length ? '型号未知' : '没有发现板子')}</b>
            {row.board && <span className="muted">已登记为 {row.board}</span>}
          </div>
          {row.chips.map(chip => (
            <div key={chip.die} className="result-chip">
              <span className="mono">{chip.die}{chip.pending ? '（待确认）' : ''}</span>
              <span><span className="label-inline">串口 </span><code>{chip.serialPath ? shortLink(chip.serialPath) : '—'}</code></span>
              <span><span className="label-inline">下载口 </span><code>{chip.downloadUsbPath ?? '—'}</code>{chip.usbId && <small> {chip.usbId}</small>}</span>
            </div>
          ))}
          {row.flags.map((flag, index) => <p key={index} className="flag">{flag}</p>)}
        </li>
      ))}
    </ul>
  )
}

export function LeasesView({ leases }: { leases: Lease[] }) {
  const [leaseBoard, setLeaseBoard] = useState('')
  const [leaseStatus, setLeaseStatus] = useState<'all' | Lease['status']>('all')
  const leaseBoards = useMemo(() => [...new Set(leases.map(l => l.board))].sort(), [leases])
  const filteredLeases = useMemo(() => leases.filter(l => {
    if (leaseBoard && l.board !== leaseBoard) return false
    if (leaseStatus !== 'all' && l.status !== leaseStatus) return false
    return true
  }), [leases, leaseBoard, leaseStatus])

  return (
    <div className="stack">
      <div className="hist-filters">
        <select value={leaseBoard} onChange={e => setLeaseBoard(e.target.value)} aria-label="按板卡筛选租约">
          <option value="">全部板卡</option>
          {leaseBoards.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <select value={leaseStatus} onChange={e => setLeaseStatus(e.target.value as 'all' | Lease['status'])} aria-label="按租约状态筛选">
          <option value="all">全部状态</option>
          <option value="held">使用中</option>
          <option value="released">已释放</option>
          <option value="stolen">被抢锁</option>
        </select>
        {(leaseBoard || leaseStatus !== 'all') && (
          <button type="button" className="link" onClick={() => { setLeaseBoard(''); setLeaseStatus('all') }}>重置筛选</button>
        )}
      </div>
      <section className="panel hist-section">
        {!filteredLeases.length ? (
          <p className="muted" style={{ padding: 16 }}>没有匹配的租约记录。</p>
        ) : (
          <div className="audit-table">
            {filteredLeases.slice(0, 80).map(lease => (
              <div key={lease.id} className={`audit-row lease-row ${lease.status === 'stolen' ? 'is-failed' : ''}`}>
                <div className="audit-row-main lease-row-main">
                  <span className={`pill pill-${lease.status === 'held' ? 'mine' : lease.status === 'stolen' ? 'err' : 'ok'}`}><i />{LEASE_STATUS[lease.status]}</span>
                  <span className="tag">{lease.board}</span>
                  <span className="audit-actor">{shortHolder(lease.holder)}</span>
                  <span className="audit-summary">
                    <span className="audit-detail">{lease.purpose}</span>
                    {lease.status === 'stolen' && lease.endReason && <span className="err-text">原因：{lease.endReason}</span>}
                  </span>
                  <span className="lease-times">
                    <time>{formatTime(lease.startedAt)}</time>
                    <span className="muted">→</span>
                    <time>{lease.endedAt ? formatTime(lease.endedAt) : '进行中'}</time>
                    <span className="tag">{formatDuration(lease.startedAt, lease.endedAt)}</span>
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

export function ScansView({ scans }: { scans: Scan[] }) {
  return (
    <div className="stack">
      {!scans.length ? (
        <div className="blank"><p>还没有历史扫描记录。</p></div>
      ) : (
        scans.map(scan => (
          <details key={scan.id} className="panel scan-record">
            <summary>
              <span className={`pill pill-${scan.status === 'done' ? 'ok' : scan.status === 'running' ? 'mine' : 'err'}`}><i />{SCAN_STATUS[scan.status]}</span>
              <time>{formatTime(scan.startedAt)}</time>
              <span className="audit-actor">{shortHolder(scan.holder)}</span>
              <span className="muted">槽位 {scan.scope.join('、')}</span>
              <span className="tag">{formatDuration(scan.startedAt, scan.finishedAt)}</span>
              <span className="muted" style={{ marginLeft: 'auto' }}>发现 {scan.result.length} 个槽位结果</span>
            </summary>
            <div style={{ marginTop: 12 }}>
              <ScanRows rows={scan.result} />
            </div>
          </details>
        ))
      )}
    </div>
  )
}
