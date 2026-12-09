/** Action audit sub-view for temporary History page. */
import { useMemo, useState } from 'react'
import type { Action } from '../../../shared/types.ts'
import { formatTime, shortHolder, shortenLinks } from '../../components/index.ts'
import { ACTION_GROUPS, ACTIONS, actionGroupOf, dateBucket, type HistoryGroupId } from './historyMeta.ts'

export function ActionsView({
  actions,
  group,
  setGroup,
  board,
  setBoard,
  actor,
  setActor,
  statusFilter,
  setStatusFilter,
  rangeFilter,
  setRangeFilter,
  query,
  setQuery,
  filteredActions,
  groupCounts,
  hasFilters,
  resetFilters,
}: {
  actions: Action[]
  group: HistoryGroupId
  setGroup: (g: HistoryGroupId) => void
  board: string
  setBoard: (b: string) => void
  actor: string
  setActor: (a: string) => void
  statusFilter: 'all' | 'ok' | 'fail'
  setStatusFilter: (s: 'all' | 'ok' | 'fail') => void
  rangeFilter: 'all' | '1h' | '24h' | '7d'
  setRangeFilter: (r: 'all' | '1h' | '24h' | '7d') => void
  query: string
  setQuery: (q: string) => void
  filteredActions: Action[]
  groupCounts: Record<HistoryGroupId, number>
  hasFilters: boolean
  resetFilters: () => void
}) {
  const [groupBy, setGroupBy] = useState<'date' | 'module'>('date')
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [pageSize, setPageSize] = useState(30)

  const boards = useMemo(() => [...new Set(actions.map(a => a.board).filter((n): n is string => !!n))].sort(), [actions])
  const actors = useMemo(() => [...new Set(actions.map(a => shortHolder(a.actor)))].sort(), [actions])
  const visibleActions = useMemo(() => filteredActions.slice(0, pageSize), [filteredActions, pageSize])

  const groupedSections = useMemo(() => {
    if (groupBy === 'module') {
      const map = new Map<string, { key: string, title: string, subtitle?: string, items: Action[] }>()
      for (const g of ACTION_GROUPS) map.set(g.id, { key: g.id, title: g.label, subtitle: g.description, items: [] })
      for (const a of visibleActions) map.get(actionGroupOf(a.kind).id)!.items.push(a)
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

  return (
    <div className="stack">
      <div className="hist-groups" role="tablist" aria-label="按功能分组筛选">
        <button type="button" role="tab" aria-selected={group === 'all'} className={`hist-group-pill ${group === 'all' ? 'active' : ''}`} onClick={() => { setGroup('all'); setPageSize(30) }}>
          <span>全部分组</span>
          <span className="hist-count">{groupCounts.all}</span>
        </button>
        {ACTION_GROUPS.map(g => (
          <button key={g.id} type="button" role="tab" aria-selected={group === g.id} className={`hist-group-pill ${group === g.id ? 'active' : ''}`} onClick={() => { setGroup(g.id); setPageSize(30) }} title={g.description}>
            <span>{g.label}</span>
            <span className="hist-count">{groupCounts[g.id]}</span>
          </button>
        ))}
      </div>

      <div className="hist-filters">
        <input className="hist-search" type="search" value={query} onChange={e => { setQuery(e.target.value); setPageSize(30) }} placeholder="搜索操作、板卡、操作者、详情或报错…" aria-label="搜索审计记录" />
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
        {hasFilters && <button type="button" className="link" onClick={resetFilters}>重置筛选</button>}
      </div>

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
                      <button type="button" className="audit-row-main" onClick={() => setExpandedId(expanded ? null : action.id)} aria-expanded={expanded}>
                        <span className={`status-dot ${action.ok ? 'ok' : 'err'}`} title={action.ok ? '成功' : '失败'} />
                        <time className="audit-time">{formatTime(action.at)}</time>
                        <span className="audit-group-tag">{g.label}</span>
                        <span className="audit-action">{ACTIONS[action.kind] ?? action.kind}</span>
                        <span className="audit-actor">{shortHolder(action.actor)}</span>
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
                            <dt>执行状态</dt><dd><span className={`pill pill-${action.ok ? 'ok' : 'err'}`}><i />{action.ok ? '成功' : '失败'}</span></dd>
                          </dl>
                          {action.detail && <div className="audit-drawer-block"><span className="label-inline">操作详情</span><pre>{action.detail}</pre></div>}
                          {action.message && <div className="audit-drawer-block"><span className="label-inline">{action.ok ? '附加说明' : '错误信息'}</span><pre className={action.ok ? '' : 'err-text'}>{action.message}</pre></div>}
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
  )
}
