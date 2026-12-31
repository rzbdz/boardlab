/** 工作台外观: the other workbench frontends this boardd offers, as links that open them. */
import { api } from '../../api.ts'
import { GroupedList, Panel, Row, StatusDot } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { FrontendOption } from './useFrontends.ts'

export interface FrontendRowProps {
  /** The frontend, whether it is the one in use, and the address that opens it. */
  frontend: FrontendOption
}

export const FrontendRow = overridable('FrontendRow', function FrontendRow({ frontend }: FrontendRowProps) {
  return (
    <Row className="settings-frontend-row" data-frontend-id={frontend.id}>
      <div className="settings-frontend-main">
        <span className="settings-frontend-name">{frontend.name}</span>
        <span className="settings-frontend-sub">{frontend.builtin ? 'BoardLab 自带' : '由模块提供'}</span>
      </div>
      {frontend.current ? (
        <StatusDot tone="mine" label="正在使用" />
      ) : (
        <a
          className="btn settings-frontend-link"
          href={frontend.href}
          onClick={event => {
            event.preventDefault()
            void api.chooseFrontend(frontend.id).then(() => { window.location.reload() }).catch(() => { window.location.assign(frontend.href) })
          }}
        >
          切换
        </a>
      )}
    </Row>
  )
})

export interface FrontendSectionProps {
  /** The frontends to offer, from `useFrontends()`. */
  frontends: FrontendOption[]
}

export const FrontendSection = overridable('FrontendSection', function FrontendSection({ frontends }: FrontendSectionProps) {
  return (
    <Panel padded>
      <div className="stack-16">
        <div className="settings-card-title-wrap">
          <h2 className="settings-card-title">工作台外观</h2>
          <p className="settings-card-sub">选择打开哪个工作台。切换只影响这次打开，不改变 boardd 的默认设置。</p>
        </div>
        <GroupedList>
          {frontends.map(frontend => <FrontendRow key={frontend.id} frontend={frontend} />)}
        </GroupedList>
      </div>
    </Panel>
  )
})
