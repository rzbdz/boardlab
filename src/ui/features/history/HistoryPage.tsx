/** Temporary History page (wrapped from previous UI until redesigned). */
import { useEffect, useMemo, useState } from 'react'
import type { Action, Lease, Scan } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { IconDownload, IconRefresh, formatTime, shortHolder } from '../../components/index.ts'
import { ActionsView } from './ActionsView.tsx'
import { ACTIONS, actionGroupOf, downloadFile, type HistoryGroupId } from './historyMeta.ts'
import { LeasesView, ScansView } from './LeasesAndScansView.tsx'

export function HistoryPage() {
  const { refreshKey } = useShell()
  const [history, setHistory] = useState<{ actions: Action[], leases: Lease[], scans: Scan[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [subTab, setSubTab] = useState<'actions' | 'leases' | 'scans'>('actions')

  const [group, setGroup] = useState<HistoryGroupId>('all')
  const [board, setBoard] = useState('')
  const [actor, setActor] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'fail'>('all')
  const [rangeFilter, setRangeFilter] = useState<'all' | '1h' | '24h' | '7d'>('all')
  const [query, setQuery] = useState('')

  const reload = () => {
    setLoading(true)
    void api.history().then(data => { setHistory(data); setLoading(false) }).catch(() => setLoading(false))
  }

  useEffect(() => {
    void api.history().then(data => { setHistory(data); setLoading(false) })
  }, [refreshKey])

  const actions = history?.actions ?? []
  const leases = history?.leases ?? []
  const scans = history?.scans ?? []

  const baseFilteredActions = useMemo(() => {
    const now = Date.now()
    const cutoff = rangeFilter === '1h' ? now - 3_600_000 : rangeFilter === '24h' ? now - 86_400_000 : rangeFilter === '7d' ? now - 7 * 86_400_000 : 0
    const q = query.trim().toLowerCase()
    return actions.filter(a => {
      if (board && a.board !== board) return false
      if (actor && shortHolder(a.actor) !== actor) return false
      if (statusFilter === 'ok' && !a.ok) return false
      if (statusFilter === 'fail' && a.ok) return false
      if (cutoff && new Date(a.at).getTime() < cutoff) return false
      if (q) {
        const hay = `${ACTIONS[a.kind] ?? a.kind} ${a.kind} ${shortHolder(a.actor)} ${a.board ?? ''} ${a.detail ?? ''} ${a.message ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [actions, board, actor, statusFilter, rangeFilter, query])

  const groupCounts = useMemo(() => {
    const counts: Record<HistoryGroupId, number> = { all: baseFilteredActions.length, lease: 0, control: 0, boot: 0, scan: 0, module: 0 }
    for (const a of baseFilteredActions) counts[actionGroupOf(a.kind).id] += 1
    return counts
  }, [baseFilteredActions])

  const filteredActions = useMemo(() => (
    group === 'all' ? baseFilteredActions : baseFilteredActions.filter(a => actionGroupOf(a.kind).id === group)
  ), [baseFilteredActions, group])

  const stats = useMemo(() => {
    const dayAgo = Date.now() - 86_400_000
    const last24h = actions.filter(a => new Date(a.at).getTime() >= dayAgo).length
    const failed = actions.filter(a => !a.ok).length
    const okRate = actions.length ? Math.round(((actions.length - failed) / actions.length) * 100) : 100
    const activeLeases = leases.filter(l => l.status === 'held').length
    return { total: actions.length, last24h, failed, okRate, activeLeases }
  }, [actions, leases])

  const hasFilters = !!(board || actor || statusFilter !== 'all' || rangeFilter !== 'all' || query.trim() || group !== 'all')
  const resetFilters = () => { setGroup('all'); setBoard(''); setActor(''); setStatusFilter('all'); setRangeFilter('all'); setQuery('') }

  const exportCsv = () => {
    const header = ['id', 'time', 'group', 'action', 'actor', 'board', 'status', 'detail', 'message']
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const rows = filteredActions.map(a => [
      a.id, a.at, actionGroupOf(a.kind).label, ACTIONS[a.kind] ?? a.kind, shortHolder(a.actor), a.board ?? '', a.ok ? '成功' : '失败', a.detail ?? '', a.message ?? '',
    ].map(escape).join(','))
    downloadFile(`boardlab-audit-${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + [header.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8')
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">历史</h1>
        </div>
      </div>

      <div className="legacy-scope">
        {!history ? <p className="muted">加载审计记录中…</p> : (
          <div className="hist-shell">
            <div className="hist-kpis">
              <div className="hist-kpi">
                <span className="hist-kpi-label">审计事件总数</span>
                <strong className="hist-kpi-val">{stats.total}</strong>
                <span className="hist-kpi-sub">近 24 小时 {stats.last24h} 条</span>
              </div>
              <div className="hist-kpi">
                <span className="hist-kpi-label">执行成功率</span>
                <strong className={`hist-kpi-val ${stats.failed > 0 ? '' : 'ok-text'}`}>{stats.okRate}%</strong>
                <span className="hist-kpi-sub">{stats.failed > 0 ? `失败 ${stats.failed} 条` : '全部执行成功'}</span>
              </div>
              <div className="hist-kpi">
                <span className="hist-kpi-label">租约流转</span>
                <strong className="hist-kpi-val">{leases.length}</strong>
                <span className="hist-kpi-sub">当前活跃 {stats.activeLeases} 个</span>
              </div>
              <div className="hist-kpi">
                <span className="hist-kpi-label">历史扫描</span>
                <strong className="hist-kpi-val">{scans.length}</strong>
                <span className="hist-kpi-sub">{scans[0] ? `最近 ${formatTime(scans[0].startedAt)}` : '暂无扫描'}</span>
              </div>
            </div>

            <div className="mod-bar">
              <div className="seg-tabs" role="tablist" aria-label="历史视图">
                <button type="button" role="tab" aria-selected={subTab === 'actions'} className={subTab === 'actions' ? 'active' : ''} onClick={() => setSubTab('actions')}>操作审计 <span className="num">{actions.length}</span></button>
                <button type="button" role="tab" aria-selected={subTab === 'leases'} className={subTab === 'leases' ? 'active' : ''} onClick={() => setSubTab('leases')}>租约流转 <span className="num">{leases.length}</span></button>
                <button type="button" role="tab" aria-selected={subTab === 'scans'} className={subTab === 'scans' ? 'active' : ''} onClick={() => setSubTab('scans')}>扫描记录 <span className="num">{scans.length}</span></button>
              </div>
              <div className="actions">
                {subTab === 'actions' && (
                  <button type="button" onClick={exportCsv} disabled={!filteredActions.length}><IconDownload size={14} /> 导出 CSV</button>
                )}
                <button type="button" onClick={reload} disabled={loading}><IconRefresh size={14} /> 刷新</button>
              </div>
            </div>

            {subTab === 'actions' && (
              <ActionsView
                actions={actions}
                group={group}
                setGroup={setGroup}
                board={board}
                setBoard={setBoard}
                actor={actor}
                setActor={setActor}
                statusFilter={statusFilter}
                setStatusFilter={setStatusFilter}
                rangeFilter={rangeFilter}
                setRangeFilter={setRangeFilter}
                query={query}
                setQuery={setQuery}
                filteredActions={filteredActions}
                groupCounts={groupCounts}
                hasFilters={hasFilters}
                resetFilters={resetFilters}
              />
            )}
            {subTab === 'leases' && <LeasesView leases={leases} />}
            {subTab === 'scans' && <ScansView scans={scans} />}
          </div>
        )}
      </div>
    </div>
  )
}
