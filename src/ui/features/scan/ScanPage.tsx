/** Temporary Scan page (wrapped from previous UI until redesigned). */
import { useEffect, useState, type ReactNode } from 'react'
import type { Proposal, Scan, ScanRow } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { formatTime, shortHolder, shortenLinks, shortLink } from '../../components/index.ts'

const KIND: Record<Proposal['kind'], string> = {
  'new-board': '新板',
  'replace-board': '换板',
  'serial-moved': '串口',
  'download-moved': '下载口',
  'product-changed': '型号',
  'slot-empty': '空槽位',
}

const STATUS: Record<Scan['status'], string> = {
  running: '进行中',
  done: '完成',
  failed: '失败',
  cancelled: '已取消',
}

function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'mine' | 'err', children: ReactNode }) {
  return <span className={`pill pill-${tone}`}><i />{children}</span>
}

function Section({ title, extra, children }: { title: string, extra?: ReactNode, children: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-head"><h3>{title}</h3>{extra}</header>
      {children}
    </section>
  )
}

function ScanResultList({ rows }: { rows: ScanRow[] }) {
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

const needsName = (item: Proposal) => item.kind === 'new-board' && !item.change.name

function ProposalList({ proposals }: { proposals: Proposal[] }) {
  const { run } = useShell()
  const [names, setNames] = useState<Record<string, string>>({})
  if (!proposals.length) return null
  const unnamed = proposals.filter(item => needsName(item) && !names[item.id]?.trim())
  return (
    <Section
      title={`清单改动建议 · ${proposals.length}`}
      extra={(
        <div className="actions">
          <button type="button" onClick={() => void run('已全部拒绝', () => api.proposals(proposals.map(i => i.id), 'reject'))}>全部拒绝</button>
          <button
            type="button"
            className="primary"
            disabled={unnamed.length > 0}
            title={unnamed.length ? '先给新板子填板名' : undefined}
            onClick={() => void run('已全部应用', () => api.proposals(proposals.map(i => i.id), 'apply', names))}
          >
            全部应用
          </button>
        </div>
      )}
    >
      <ul className="proposals">
        {proposals.map(item => (
          <li key={item.id}>
            <span className="kind-badge">{KIND[item.kind]}</span>
            <span className="grow">{shortenLinks(item.summary)}</span>
            {needsName(item) && (
              <input
                className="board-name"
                value={names[item.id] ?? ''}
                onChange={event => setNames({ ...names, [item.id]: event.target.value })}
                placeholder="板名，例如 mijia-dev"
                aria-label={`槽位 ${item.slot} 的板名`}
              />
            )}
            <span className="actions">
              <button type="button" onClick={() => void run('已拒绝', () => api.proposals([item.id], 'reject'))}>拒绝</button>
              <button
                type="button"
                className="primary"
                disabled={needsName(item) && !names[item.id]?.trim()}
                onClick={() => void run('已应用', () => api.proposals([item.id], 'apply', needsName(item) ? { [item.id]: names[item.id]!.trim() } : undefined))}
              >
                应用
              </button>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function ScanPage() {
  const { state, run, confirm } = useShell()
  const [selected, setSelected] = useState<number[]>(() => state.slots.map(slot => slot.slot))
  const [evidence, setEvidence] = useState<Array<{ slot: number | null, label: string, body: string }> | null>(null)
  const availableSlots = state.slots.map(slot => slot.slot)
  const activeSelected = selected.filter(slot => availableSlots.includes(slot))
  const scan = state.scan
  const running = scan?.status === 'running'
  const boardIn = (slot: number) => state.boards.find(board => board.slot === slot)
  const blocked = state.boards.filter(board => !!board.lease)
  const toggle = (slot: number) => setSelected(
    activeSelected.includes(slot) ? activeSelected.filter(item => item !== slot) : [...activeSelected, slot].sort((a, b) => a - b),
  )
  const minor = state.firmware.find(item => item.soc === 'k3' && item.purpose === 'minor-board-info')
  useEffect(() => setEvidence(null), [scan?.id])

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">扫描</h1>
        </div>
      </div>

      <div className="legacy-scope">
        <div className="columns">
          <div className="stack">
            <Section title="一键扫描">
              <p className="muted">逐个槽位按 fastboot，记录响应的串口和新出现的下载口；K3 板子往内存加载 minor-board-info 读型号，最后复位恢复正常启动。只能复位的槽位改按复位，靠启动输出认串口。不烧录、不擦除、不改板上配置。</p>
              <fieldset className="toggles" disabled={running} aria-label="扫描范围">
                {state.slots.map(slot => (
                  <label key={slot.slot} className={activeSelected.includes(slot.slot) ? 'on' : ''}>
                    <input type="checkbox" checked={activeSelected.includes(slot.slot)} onChange={() => toggle(slot.slot)} />
                    <span>槽位 {slot.slot}</span>
                    <small>{boardIn(slot.slot)?.name ?? '空'}{slot.canFastboot ? '' : ' · 只能复位'}</small>
                  </label>
                ))}
              </fieldset>
              {!state.slots.length && <p className="warn-text">还没有槽位：请先在「模块」里启用并配置 Home Assistant 或自定义槽位。</p>}
              {!minor && <p className="warn-text">boardd 没有自带 K3 的 minor-board-info 固件，只能对应串口和下载口，读不到型号。</p>}
              {blocked.length > 0 && (
                <p className="warn-text" style={{ marginBottom: 12 }}>
                  {blocked.map(board => board.lease!.holder === state.you ? `${board.name} 被你拿着锁` : `${board.name} 正被 ${shortHolder(board.lease!.holder)} 使用`).join('；')}。有板子被拿着锁时不能扫描，先放锁或等别人用完。
                </p>
              )}
              <div className="actions">
                {running ? (
                  <button type="button" className="danger" onClick={() => void run('已请求取消', () => api.cancelScan(scan!.id))}>取消扫描</button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={!activeSelected.length || blocked.length > 0}
                    onClick={() => confirm({
                      title: '开始扫描',
                      action: '开始扫描',
                      toastLabel: '已开始扫描',
                      body: `将锁住槽位 ${activeSelected.join('、')}，停掉所有 serial-mux 守护进程，逐个切换到 fastboot、加载诊断镜像，结束后复位；只能复位的槽位会被复位两次。扫描期间别人不能使用这些板子。`,
                      run: () => api.scan(activeSelected),
                    })}
                  >
                    开始扫描
                  </button>
                )}
              </div>
            </Section>
            <ProposalList proposals={state.proposals} />
          </div>

          <div className="stack">
            {scan ? (
              <Section
                title={`扫描 · ${formatTime(scan.startedAt)}`}
                extra={<Pill tone={scan.status === 'done' ? 'ok' : scan.status === 'running' ? 'mine' : 'err'}>{STATUS[scan.status]}</Pill>}
              >
                {scan.message && <p className="warn-text" style={{ marginBottom: 10 }}>{scan.message}</p>}
                <ol className="steps" aria-live="polite">
                  {scan.steps.map(step => (
                    <li key={step.seq}>
                      <time>{formatTime(step.at, false)}</time>
                      <span className={`slot-tag ${step.slot === null ? 'ghost' : ''}`}>{step.slot ?? '·'}</span>
                      <span>{shortenLinks(step.summary)}</span>
                    </li>
                  ))}
                </ol>
                <ScanResultList rows={scan.result} />
                {!running && !evidence && (
                  <div style={{ marginTop: 12 }}>
                    <button type="button" className="link" onClick={async () => setEvidence(await api.evidence(scan.id))}>查看原始证据</button>
                  </div>
                )}
                {evidence && (
                  <div className="evidence">
                    {evidence.map((item, index) => (
                      <details key={index}>
                        <summary>{item.slot !== null ? `槽位 ${item.slot} · ` : ''}{shortenLinks(item.label)}</summary>
                        <pre>{item.body || '（空）'}</pre>
                      </details>
                    ))}
                  </div>
                )}
              </Section>
            ) : (
              <Section title="扫描结果"><p className="muted">还没有扫描过。</p></Section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
