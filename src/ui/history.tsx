/** Enterprise-grade Audit & History Center with functional grouping, multi-dimensional filtering, and expandable inspection. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Action, Lease, Scan, ScanRow } from '../shared/types.ts'
import { api } from './api.ts'
import { IconDownload, IconRefresh } from './icons.tsx'

export type HistoryGroupId = 'all' | 'lease' | 'control' | 'boot' | 'scan' | 'module'

interface GroupMeta {
  id: Exclude<HistoryGroupId, 'all'>
  label: string
  description: string
  kinds: readonly string[]
}

export const ACTION_GROUPS: readonly GroupMeta[] = [
  {
    id: 'lease',
    label: '租约与排队',
    description: '开发板拿锁、放锁、排队与抢锁记录',
    kinds: ['lock', 'unlock', 'queue', 'unqueue', 'steal'],
  },
  {
    id: 'control',
    label: '电源与控制',
    description: '复位、进入 fastboot、HA 与自定义槽位控制',
    kinds: ['reset', 'fastboot', 'slot-save', 'slot-remove', 'slots-confirm', 'slots-sync', 'ha-config', 'ha-test'],
  },
  {
    id: 'boot',
    label: '启动与串口',
    description: '内存启动、固件加载与串口命令输入',
    kinds: ['boot', 'stage', 'send', 'image', 'image-remove'],
  },
  {
    id: 'scan',
    label: '扫描与资产',
    description: '一键扫描、拓扑建议应用与板卡/实验室资产变更',
    kinds: ['scan', 'scan-end', 'scan-cancel', 'proposal-apply', 'proposal-reject', 'add', 'remove', 'edit', 'lab-config', 'lab-test', 'lab-sync', 'lab-add', 'lab-remove'],
  },
  {
    id: 'module',
    label: '模块与市场',
    description: '模块启停、配置、文件上传、安装卸载与软件源同步',
    kinds: [
      'module-config', 'module-toggle', 'module-enable', 'module-disable', 'module-action',
      'module-install', 'module-uninstall', 'module-reload',
      'module-file-upload', 'module-file-restore',
      'module-source-save', 'module-source-remove', 'module-source-sync',
    ],
  },
]

const KIND_TO_GROUP = new Map<string, GroupMeta>()
for (const g of ACTION_GROUPS) {
  for (const k of g.kinds) KIND_TO_GROUP.set(k, g)
}

export function actionGroupOf(kind: string): GroupMeta {
  return KIND_TO_GROUP.get(kind) ?? ACTION_GROUPS[3]!
}

function formatDuration(startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime()
  const end = endIso ? new Date(endIso).getTime() : Date.now()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—'
  const sec = Math.floor((end - start) / 1000)
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分 ${sec % 60} 秒`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时 ${min % 60} 分`
  const days = Math.floor(hr / 24)
  return `${days} 天 ${hr % 24} 小时`
}

function dateBucket(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const dayKey = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
  const today = dayKey(now)
  const yesterdayDate = new Date(now.getTime() - 86_400_000)
  const yesterday = dayKey(yesterdayDate)
  const target = dayKey(d)
  if (target === today) return `今天 · ${target}`
  if (target === yesterday) return `昨天 · ${target}`
  return target
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export interface HistoryUiDeps {
  Pill: (props: { tone: 'ok' | 'warn' | 'mine' | 'err', children: ReactNode }) => ReactNode
  SegTabs: <T extends string>(props: { label: string, value: T, onChange: (value: T) => void, items: Array<{ key: T, label: ReactNode }> }) => ReactNode
  ScanResult: (props: { rows: ScanRow[] }) => ReactNode
  time: (iso: string | null, withDate?: boolean) => string
  who: (holder: string) => string
  shortenLinks: (text: string) => string
  ACTIONS: Record<string, string>
  STATUS: Record<Scan['status'], string>
  LEASE: Record<Lease['status'], string>
}

export function HistoryTab(props: { refreshKey: number, ui: HistoryUiDeps }) {
  const { Pill, SegTabs, ScanResult, time, who, shortenLinks, ACTIONS, STATUS, LEASE } = props.ui
  const [history, setHistory] = useState<{ actions: Action[], leases: Lease[], scans: Scan[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [subTab, setSubTab] = useState<'actions' | 'leases' | 'scans'>('actions')

  // Action audit filters
  const [group, setGroup] = useState<HistoryGroupId>('all')
  const [board, setBoard] = useState('')
  const [actor, setActor] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'fail'>('all')
  const [rangeFilter, setRangeFilter] = useState<'all' | '1h' | '24h' | '7d'>('all')
  const [query, setQuery] = useState('')
  const [groupBy, setGroupBy] = useState<'date' | 'module'>('date')
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [pageSize, setPageSize] = useState(30)

  // Lease filters
  const [leaseBoard, setLeaseBoard] = useState('')
  const [leaseStatus, setLeaseStatus] = useState<'all' | Lease['status']>('all')

  const reload = () => {
    setLoading(true)
    void api.history().then(data => { setHistory(data); setLoading(false) }).catch(() => setLoading(false))
  }

  useEffect(() => {
    void api.history().then(data => { setHistory(data); setLoading(false) })
  }, [props.refreshKey])

  const actions = history?.actions ?? []
  const leases = history?.leases ?? []
  const scans = history?.scans ?? []

  const boards = useMemo(
    () => [...new Set(actions.map(a => a.board).filter((n): n is string => !!n))].sort(),
    [actions],
  )
  const actors = useMemo(
    () => [...new Set(actions.map(a => who(a.actor)))].sort(),
    [actions, who],
  )
  const leaseBoards = useMemo(
    () => [...new Set(leases.map(l => l.board))].sort(),
    [leases],
  )

  // Base filtered actions (excluding category group so category counts stay accurate)
  const baseFilteredActions = useMemo(() => {
    const now = Date.now()
    const cutoff = rangeFilter === '1h' ? now - 3_600_000 : rangeFilter === '24h' ? now - 86_400_000 : rangeFilter === '7d' ? now - 7 * 86_400_000 : 0
    const q = query.trim().toLowerCase()
    return actions.filter(a => {
      if (board && a.board !== board) return false
      if (actor && who(a.actor) !== actor) return false
      if (statusFilter === 'ok' && !a.ok) return false
      if (statusFilter === 'fail' && a.ok) return false
      if (cutoff && new Date(a.at).getTime() < cutoff) return false
      if (q) {
        const hay = `${ACTIONS[a.kind] ?? a.kind} ${a.kind} ${who(a.actor)} ${a.board ?? ''} ${a.detail ?? ''} ${a.message ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [actions, board, actor, statusFilter, rangeFilter, query, ACTIONS, who])

  const groupCounts = useMemo(() => {
    const counts: Record<HistoryGroupId, number> = { all: baseFilteredActions.length, lease: 0, control: 0, boot: 0, scan: 0, module: 0 }
    for (const a of baseFilteredActions) {
      const g = actionGroupOf(a.kind)
      counts[g.id] += 1
    }
    return counts
  }, [baseFilteredActions])

  const filteredActions = useMemo(() => {
    if (group === 'all') return baseFilteredActions
    return baseFilteredActions.filter(a => actionGroupOf(a.kind).id === group)
  }, [baseFilteredActions, group])

  const visibleActions = useMemo(() => filteredActions.slice(0, pageSize), [filteredActions, pageSize])

  const groupedSections = useMemo(() => {
    if (groupBy === 'module') {
      const map = new Map<string, { key: string, title: string, subtitle?: string, items: Action[] }>()
      for (const g of ACTION_GROUPS) {
        map.set(g.id, { key: g.id, title: g.label, subtitle: g.description, items: [] })
      }
      for (const a of visibleActions) {
        const g = actionGroupOf(a.kind)
        map.get(g.id)!.items.push(a)
      }
      return [...map.values()].filter(s => s.items.length > 0)
    }
    const map = new Map<string, { key: string, title: string, items: Action[] }>()
    for (const a of visibleActions) {
      const bucket = dateBucket(a.at)
      let sec = map.get(bucket)
      if (!sec) { sec = { key: bucket, title: bucket, items: [] }; map.set(bucket, sec) }
      sec.items.push(a)
    }
    return [...map.values()]
  }, [visibleActions, groupBy])

  const filteredLeases = useMemo(() => leases.filter(l => {
    if (leaseBoard && l.board !== leaseBoard) return false
    if (leaseStatus !== 'all' && l.status !== leaseStatus) return false
    return true
  }), [leases, leaseBoard, leaseStatus])

  // Summary KPIs
  const stats = useMemo(() => {
    const dayAgo = Date.now() - 86_400_000
    const last24h = actions.filter(a => new Date(a.at).getTime() >= dayAgo).length
    const failed = actions.filter(a => !a.ok).length
    const okRate = actions.length ? Math.round(((actions.length - failed) / actions.length) * 100) : 100
    const activeLeases = leases.filter(l => l.status === 'held').length
    return { total: actions.length, last24h, failed, okRate, activeLeases }
  }, [actions, leases])

  if (!history) return <p className="muted">加载审计记录中…</p>

  const hasFilters = !!(board || actor || statusFilter !== 'all' || rangeFilter !== 'all' || query.trim() || group !== 'all')
  const resetFilters = () => {
    setGroup('all'); setBoard(''); setActor(''); setStatusFilter('all'); setRangeFilter('all'); setQuery(''); setPageSize(30)
  }

  const exportCsv = () => {
    const header = ['id', 'time', 'group', 'action', 'actor', 'board', 'status', 'detail', 'message']
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const rows = filteredActions.map(a => [
      a.id, a.at, actionGroupOf(a.kind).label, ACTIONS[a.kind] ?? a.kind, who(a.actor), a.board ?? '', a.ok ? '成功' : '失败', a.detail ?? '', a.message ?? '',
    ].map(escape).join(','))
    downloadFile(`boardlab-audit-${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + [header.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8')
  }

  return (
    <div className="hist-shell">
      {/* KPI Summary Strip */}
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
          <span className="hist-kpi-sub">{scans[0] ? `最近 ${time(scans[0].startedAt)}` : '暂无扫描'}</span>
        </div>
      </div>

      {/* Top View Bar */}
      <div className="mod-bar">
        <SegTabs
          label="历史视图"
          value={subTab}
          onChange={setSubTab}
          items={[
            { key: 'actions', label: <>操作审计 <span className="num">{actions.length}</span></> },
            { key: 'leases', label: <>租约流转 <span className="num">{leases.length}</span></> },
            { key: 'scans', label: <>扫描记录 <span className="num">{scans.length}</span></> },
          ]}
        />
        <div className="actions">
          {subTab === 'actions' && (
            <button type="button" onClick={exportCsv} disabled={!filteredActions.length}>
              <IconDownload size={14} /> 导出 CSV
            </button>
          )}
          <button type="button" onClick={reload} disabled={loading}>
            <IconRefresh size={14} /> 刷新
          </button>
        </div>
      </div>

      {/* View 1: Action Audit */}
      {subTab === 'actions' && (
        <div className="stack">
          {/* Functional Group Pills */}
          <div className="hist-groups" role="tablist" aria-label="按功能分组筛选">
            <button
              type="button"
              role="tab"
              aria-selected={group === 'all'}
              className={`hist-group-pill ${group === 'all' ? 'active' : ''}`}
              onClick={() => { setGroup('all'); setPageSize(30) }}
            >
              <span>全部分组</span>
              <span className="hist-count">{groupCounts.all}</span>
            </button>
            {ACTION_GROUPS.map(g => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={group === g.id}
                className={`hist-group-pill ${group === g.id ? 'active' : ''}`}
                onClick={() => { setGroup(g.id); setPageSize(30) }}
                title={g.description}
              >
                <span>{g.label}</span>
                <span className="hist-count">{groupCounts[g.id]}</span>
              </button>
            ))}
          </div>

          {/* Multi-dimensional Filter Bar */}
          <div className="hist-filters">
            <input
              className="hist-search"
              type="search"
              value={query}
              onChange={e => { setQuery(e.target.value); setPageSize(30) }}
              placeholder="搜索操作、板卡、操作者、详情或报错…"
              aria-label="搜索审计记录"
            />
            <select value={board} onChange={e => { setBoard(e.target.value); setPageSize(30) }} aria-label="按板卡筛选">
              <option value="">全部板卡</option>
              {boards.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
            <select value={actor} onChange={e => { setActor(e.target.value); setPageSize(30) }} aria-label="按操作者筛选">
              <option value="">全部操作者</option>
              {actors.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
            <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value as 'all' | 'ok' | 'fail'); setPageSize(30) }} aria-label="按结果筛选">
              <option value="all">全部结果</option>
              <option value="ok">仅成功</option>
              <option value="fail">仅失败</option>
            </select>
            <select value={rangeFilter} onChange={e => { setRangeFilter(e.target.value as 'all' | '1h' | '24h' | '7d'); setPageSize(30) }} aria-label="按时间范围筛选">
              <option value="all">全部时间</option>
              <option value="1h">近 1 小时</option>
              <option value="24h">近 24 小时</option>
              <option value="7d">近 7 天</option>
            </select>
            <div className="hist-view-toggle" role="group" aria-label="分组方式">
              <button type="button" className={groupBy === 'date' ? 'active' : ''} onClick={() => setGroupBy('date')}>按日期</button>
              <button type="button" className={groupBy === 'module' ? 'active' : ''} onClick={() => setGroupBy('module')}>按功能</button>
            </div>
            {hasFilters && (
              <button type="button" className="link" onClick={resetFilters}>重置筛选</button>
            )}
          </div>

          {/* Grouped Audit List */}
          {!groupedSections.length ? (
            <div className="blank">
              <p>当前筛选条件下没有匹配的操作记录。</p>
              {hasFilters && <button type="button" onClick={resetFilters}>清除筛选条件</button>}
            </div>
          ) : (
            <div className="hist-sections">
              {groupedSections.map(sec => (
                <section key={sec.key} className="panel hist-section">
                  <header className="hist-section-head">
                    <div className="hist-section-title">
                      <h3>{sec.title}</h3>
                      {'subtitle' in sec && typeof sec.subtitle === 'string' && sec.subtitle && <span className="muted">{sec.subtitle}</span>}
                    </div>
                    <span className="tag">{sec.items.length} 条</span>
                  </header>
                  <div className="audit-table">
                    {sec.items.map(action => {
                      const g = actionGroupOf(action.kind)
                      const expanded = expandedId === action.id
                      return (
                        <div key={action.id} className={`audit-row ${action.ok ? '' : 'is-failed'} ${expanded ? 'is-expanded' : ''}`}>
                          <button
                            type="button"
                            className="audit-row-main"
                            onClick={() => setExpandedId(expanded ? null : action.id)}
                            aria-expanded={expanded}
                          >
                            <span className={`status-dot ${action.ok ? 'ok' : 'err'}`} title={action.ok ? '成功' : '失败'} />
                            <time className="audit-time">{time(action.at)}</time>
                            <span className={`audit-group-tag group-${g.id}`}>{g.label}</span>
                            <span className="audit-action">{ACTIONS[action.kind] ?? action.kind}</span>
                            <span className="audit-actor">{who(action.actor)}</span>
                            <span className="audit-target">
                              {action.board ? <span className="tag">{action.board}</span> : <span className="muted">系统</span>}
                            </span>
                            <span className="audit-summary">
                              {action.detail && <span className="audit-detail">{shortenLinks(action.detail)}</span>}
                              {!action.ok && action.message && <span className="err-text">失败：{action.message}</span>}
                              {action.ok && action.message && <span className="muted">{action.message}</span>}
                            </span>
                          </button>
                          {expanded && (
                            <div className="audit-drawer">
                              <dl className="audit-meta">
                                <dt>事件 ID</dt><dd><code>#{action.id}</code></dd>
                                <dt>精确时间</dt><dd><code>{action.at}</code></dd>
                                <dt>功能分组</dt><dd>{g.label}（<code>{action.kind}</code>）</dd>
                                <dt>操作者</dt><dd><code>{action.actor}</code></dd>
                                <dt>目标对象</dt><dd>{action.board ? <code>{action.board}</code> : '全局 / 系统级'}</dd>
                                <dt>执行状态</dt><dd><Pill tone={action.ok ? 'ok' : 'err'}>{action.ok ? '成功' : '失败'}</Pill></dd>
                              </dl>
                              {action.detail && (
                                <div className="audit-drawer-block">
                                  <span className="label-inline">操作详情</span>
                                  <pre>{action.detail}</pre>
                                </div>
                              )}
                              {action.message && (
                                <div className="audit-drawer-block">
                                  <span className="label-inline">{action.ok ? '附加说明' : '错误信息'}</span>
                                  <pre className={action.ok ? '' : 'err-text'}>{action.message}</pre>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {filteredActions.length > pageSize && (
            <div className="hist-more">
              <button type="button" onClick={() => setPageSize(pageSize + 50)}>
                加载更多（已显示 {visibleActions.length} / {filteredActions.length} 条）
              </button>
            </div>
          )}
        </div>
      )}

      {/* View 2: Leases */}
      {subTab === 'leases' && (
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
              <p className="muted" style={{ padding: '16px 0' }}>没有匹配的租约记录。</p>
            ) : (
              <div className="audit-table">
                {filteredLeases.slice(0, 80).map(lease => (
                  <div key={lease.id} className={`audit-row lease-row ${lease.status === 'stolen' ? 'is-failed' : ''}`}>
                    <div className="audit-row-main lease-row-main">
                      <Pill tone={lease.status === 'held' ? 'mine' : lease.status === 'stolen' ? 'err' : 'ok'}>{LEASE[lease.status]}</Pill>
                      <span className="tag">{lease.board}</span>
                      <span className="audit-actor">{who(lease.holder)}</span>
                      <span className="audit-summary">
                        <span className="audit-detail">{lease.purpose}</span>
                        {lease.status === 'stolen' && lease.endReason && <span className="err-text">原因：{lease.endReason}</span>}
                      </span>
                      <span className="lease-times">
                        <time>{time(lease.startedAt)}</time>
                        <span className="muted">→</span>
                        <time>{lease.endedAt ? time(lease.endedAt) : '进行中'}</time>
                        <span className="tag">{formatDuration(lease.startedAt, lease.endedAt)}</span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* View 3: Scans */}
      {subTab === 'scans' && (
        <div className="stack">
          {!scans.length ? (
            <div className="blank"><p>还没有历史扫描记录。</p></div>
          ) : (
            scans.map(scan => (
              <details key={scan.id} className="panel scan-record">
                <summary>
                  <Pill tone={scan.status === 'done' ? 'ok' : scan.status === 'running' ? 'mine' : 'err'}>{STATUS[scan.status]}</Pill>
                  <time>{time(scan.startedAt)}</time>
                  <span className="audit-actor">{who(scan.holder)}</span>
                  <span className="muted">槽位 {scan.scope.join('、')}</span>
                  <span className="tag">{formatDuration(scan.startedAt, scan.finishedAt)}</span>
                  <span className="muted" style={{ marginLeft: 'auto' }}>发现 {scan.result.length} 个槽位结果</span>
                </summary>
                <div style={{ marginTop: 12 }}>
                  <ScanResult rows={scan.result} />
                </div>
              </details>
            ))
          )}
        </div>
      )}
    </div>
  )
}
