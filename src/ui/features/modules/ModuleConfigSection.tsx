/** The settings section of the module sheet: the form generated from the manifest, the module's actions and their result. */
import { Button, Disclosure } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { ModuleField } from './ModuleField.tsx'
import type { ModuleActionOutcome, ModuleConfigModel } from './useModuleSheet.ts'

export interface ModuleConfigActionsProps {
  /** Whether to offer 保存, the form's submit button. */
  showSave: boolean
  /** Whether to offer 恢复默认参数 and 取消, while editing a form that is read-only until 编辑. */
  showEditActions: boolean
  config: ModuleConfigModel
  busy: boolean
}

export const ModuleConfigActions = overridable('ModuleConfigActions', function ModuleConfigActions({ showSave, showEditActions, config, busy }: ModuleConfigActionsProps) {
  return (
    <div className="sheet-actions">
      {showSave && (
        <Button type="submit" variant="primary" disabled={busy}>保存</Button>
      )}
      {showEditActions && (
        <>
          <Button onClick={config.restoreDefaults}>恢复默认参数</Button>
          <Button onClick={config.cancelEdit}>取消</Button>
        </>
      )}
      {config.actions.map(action => (
        <Button
          key={action.id}
          variant={action.danger ? 'danger' : 'secondary'}
          disabled={busy}
          onClick={() => void config.runAction(action)}
        >
          {action.label}
        </Button>
      ))}
    </div>
  )
})

export interface ModuleActionResultProps {
  result: ModuleActionOutcome
}

export const ModuleActionResult = overridable('ModuleActionResult', function ModuleActionResult({ result }: ModuleActionResultProps) {
  return (
    <div className="mod-action-result">
      <div className="mod-action-result-label">{result.label}结果</div>
      {result.pre
        ? <pre className="mod-action-pre">{result.text}</pre>
        : <p className="mod-action-text">{result.text}</p>}
    </div>
  )
})

export interface ModuleConfigSectionProps {
  /** The module's id, for the ids of the inputs. */
  moduleId: string
  /** The manifest's `ui.title`, else 设置. */
  title: string
  /** The manifest's `ui.description`. */
  description?: string
  config: ModuleConfigModel
  busy: boolean
}

export const ModuleConfigSection = overridable('ModuleConfigSection', function ModuleConfigSection({ moduleId, title, description, config, busy }: ModuleConfigSectionProps) {
  const { editMode, editing } = config
  const disabled = editMode && !editing
  const renderField = (f: ModuleConfigModel['primaryFields'][number]) => (
    <ModuleField
      key={f.key}
      field={f}
      id={`mod-field-${moduleId}-${f.key}`}
      value={config.values[f.key]}
      disabled={disabled}
      secretSet={Boolean(config.secretsSet[f.key])}
      onChange={value => config.setValue(f.key, value)}
    />
  )

  return (
    <div className="mod-sheet-section">
      <div className="mod-sheet-section-head">
        <span className="mod-sheet-section-title">{title}</span>
        {editMode && !editing && (
          <Button onClick={config.startEdit}>编辑</Button>
        )}
      </div>
      {description && <p className="field-hint">{description}</p>}

      {config.loading ? (
        <p className="field-hint">加载配置中…</p>
      ) : (
        <form
          className="stack-16"
          onSubmit={event => {
            event.preventDefault()
            void config.save()
          }}
        >
          {config.primaryFields.map(renderField)}
          {config.optionalFields.length > 0 && (
            <Disclosure summary="可选设置" count={config.optionalFields.length}>
              <div className="stack-16">
                {config.optionalFields.map(renderField)}
              </div>
            </Disclosure>
          )}

          <ModuleConfigActions
            showSave={config.canSave && (!editMode || editing)}
            showEditActions={editMode && editing}
            config={config}
            busy={busy}
          />
        </form>
      )}

      {config.actionResult && <ModuleActionResult result={config.actionResult} />}
    </div>
  )
})
