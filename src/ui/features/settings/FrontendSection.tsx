/** 工作台外观: the other workbench frontends this boardd offers, as links that open them. */
import { useEffect, useState } from 'react'
import { api, workbenchRoot } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { GroupedList, Panel, Row, StatusDot } from '../../components/index.ts'
import { frontendChoices, frontendsKey, type Frontend } from './frontends.ts'
import { overridable } from '../../frontend/overridable.tsx'

export const FrontendSection = overridable('FrontendSection', function FrontendSection() {
  const { modules, frontend: active } = useShell()
  const key = frontendsKey(modules)
  const [list, setList] = useState<Frontend[] | null>(null)

  useEffect(() => {
    let active = true
    // A failed read leaves the last list in place; with none, there is nothing to offer and the section stays hidden.
    void api.frontends().then(
      result => { if (active) setList(result.frontends) },
      () => {},
    )
    return () => { active = false }
  }, [key])

  const choices = frontendChoices(list, active ?? null)
  if (!choices) return null

  return (
    <Panel padded>
      <div className="stack-16">
        <div className="settings-card-title-wrap">
          <h2 className="settings-card-title">工作台外观</h2>
          <p className="settings-card-sub">选择打开哪个工作台。切换只影响这次打开，不改变 boardd 的默认设置。</p>
        </div>
        <GroupedList>
          {choices.map(frontend => (
            <Row key={frontend.id} className="settings-frontend-row" data-frontend-id={frontend.id}>
              <div className="settings-frontend-main">
                <span className="settings-frontend-name">{frontend.name}</span>
                <span className="settings-frontend-sub">{frontend.builtin ? 'BoardLab 自带' : '由模块提供'}</span>
              </div>
              {frontend.current ? (
                <StatusDot tone="mine" label="正在使用" />
              ) : (
                <a className="btn settings-frontend-link" href={`${workbenchRoot()}?frontend=${encodeURIComponent(frontend.id)}`}>
                  切换
                </a>
              )}
            </Row>
          ))}
        </GroupedList>
      </div>
    </Panel>
  )
})
