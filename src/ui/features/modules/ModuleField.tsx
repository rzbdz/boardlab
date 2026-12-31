/** One field of a module's settings form, by type: switch, password, multi-line text, or a single-line text or number. */
import { Field, Switch } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ModuleConfigField } from './useModuleSheet.ts'

/** The props of every module settings field. */
export interface ModuleFieldProps {
  field: ModuleConfigField
  /** The element id of the input, for its label. */
  id: string
  /** The value in the form; for a password field only what was typed, never the stored secret. */
  value: unknown
  disabled: boolean
  /** For a password field: whether a value is stored, so that leaving it empty keeps it. */
  secretSet: boolean
  onChange: (value: unknown) => void
}

export const ModuleSwitchField = overridable('ModuleSwitchField', function ModuleSwitchField({ field: f, value, disabled, onChange }: ModuleFieldProps) {
  return (
    <div className="mod-switch-row">
      <div className="mod-switch-text">
        <span className="field-label">{f.label}</span>
        {f.description && <span className="field-hint">{f.description}</span>}
      </div>
      <Switch checked={Boolean(value)} disabled={disabled} label={f.label} onChange={onChange} />
    </div>
  )
})

export const ModulePasswordField = overridable('ModulePasswordField', function ModulePasswordField({ field: f, id, value, disabled, secretSet, onChange }: ModuleFieldProps) {
  return (
    <Field label={f.label} hint={f.description} htmlFor={id}>
      <input
        id={id}
        className="input"
        type="password"
        autoComplete="off"
        disabled={disabled}
        value={String(value ?? '')}
        placeholder={secretSet ? '已保存，留空保持不变' : (f.placeholder || '')}
        onChange={event => onChange(event.target.value)}
      />
    </Field>
  )
})

export const ModuleTextareaField = overridable('ModuleTextareaField', function ModuleTextareaField({ field: f, id, value, disabled, onChange }: ModuleFieldProps) {
  return (
    <Field label={f.label} hint={f.description} htmlFor={id}>
      <textarea
        id={id}
        className="textarea"
        rows={4}
        disabled={disabled}
        value={String(value ?? '')}
        placeholder={f.placeholder}
        onChange={event => onChange(event.target.value)}
      />
    </Field>
  )
})

/** A single-line `string` or `number` field. */
export const ModuleInputField = overridable('ModuleInputField', function ModuleInputField({ field: f, id, value, disabled, onChange }: ModuleFieldProps) {
  return (
    <Field label={f.label} hint={f.description} htmlFor={id}>
      <input
        id={id}
        className={`input ${f.type === 'number' ? 'mono' : ''}`.trim()}
        type={f.type === 'number' ? 'number' : 'text'}
        disabled={disabled}
        required={f.required}
        value={String(value ?? '')}
        placeholder={f.placeholder}
        onChange={event => onChange(f.type === 'number' ? Number(event.target.value) : event.target.value)}
      />
    </Field>
  )
})

/** Picks the field component for the field's type. */
export const ModuleField = overridable('ModuleField', function ModuleField(props: ModuleFieldProps) {
  switch (props.field.type) {
    case 'boolean': return <ModuleSwitchField {...props} />
    case 'password': return <ModulePasswordField {...props} />
    case 'text': return <ModuleTextareaField {...props} />
    default: return <ModuleInputField {...props} />
  }
})
