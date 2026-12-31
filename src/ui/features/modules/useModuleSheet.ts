/** State and operations of the module sheet: the settings form, module actions, update, reload and uninstall. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MarketModuleSourceOffer, ModuleInfo, ModuleManifest, ModuleUiAction } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import type { KvItem } from '../../components/index.ts'
import { formatActionResult, isManualPowerModule, sourceOriginLabel } from './moduleHelpers.tsx'

/** One field of a module's settings form, as its manifest declares it. */
export type ModuleConfigField = NonNullable<NonNullable<ModuleManifest['ui']>['fields']>[number]

/** What a module action returned, ready to show under 「<label>结果」. */
export interface ModuleActionOutcome {
  label: string
  text: string
  /** Whether `text` is preformatted (JSON) rather than a sentence. */
  pre: boolean
}

/** 已停用, 运行异常, 已启用 or 启动中. */
export function moduleStatusText(module: ModuleInfo): string {
  if (!module.enabled) return '已停用'
  if (module.status === 'error') return '运行异常'
  return module.running ? '已启用' : '启动中'
}

/** The rows under 详细信息. */
export function moduleDetailItems(module: ModuleInfo): KvItem[] {
  const m = module.manifest
  return [
    { label: '模块 ID', value: m.id, mono: true },
    { label: '版本', value: `v${module.installedVersion ?? m.version}`, mono: true },
    { label: '契约', value: m.contracts.length > 0 ? m.contracts.join('、') : '—', mono: true },
    { label: '进程 ID', value: module.pid ? String(module.pid) : '—', mono: true },
    { label: '目录', value: module.dir, mono: true },
    { label: '来源', value: sourceOriginLabel(module) },
  ]
}

/**
 * The form values after a read or save: password fields empty, since boardd never returns a stored secret, and empty
 * fields filled with their default. Returns the values and which password fields have a stored value.
 */
function formValues(fields: ModuleConfigField[], config: Record<string, unknown>, secretsSet: string[] | undefined) {
  const values: Record<string, unknown> = { ...config }
  const stored: Record<string, boolean> = {}
  const secrets = new Set(secretsSet ?? [])
  for (const f of fields) {
    if (f.type === 'password') {
      stored[f.key] = secrets.has(f.key)
      values[f.key] = ''
    } else if ((values[f.key] === undefined || values[f.key] === null || values[f.key] === '') && f.default !== undefined) {
      values[f.key] = f.default
    }
  }
  return { values, stored }
}

export interface ModuleConfigModel {
  /** The fields shown at once, and those behind 可选设置. */
  primaryFields: ModuleConfigField[]
  optionalFields: ModuleConfigField[]
  /** The module's actions, run with `runAction`. */
  actions: ModuleUiAction[]
  /** Whether the fields stay read-only until 编辑. */
  editMode: boolean
  /** Whether the fields can be changed now. */
  editing: boolean
  /** Whether the saved settings are still being read. */
  loading: boolean
  /** The values in the form; a password field holds only what was typed since, never the stored secret. */
  values: Record<string, unknown>
  /** Password fields that have a stored value, by key. */
  secretsSet: Record<string, boolean>
  /** What the last action returned; null before one ran. */
  actionResult: ModuleActionOutcome | null
  /** Whether there are fields to 保存. */
  canSave: boolean
  startEdit: () => void
  setValue: (key: string, value: unknown) => void
  /** Saves the form; a password field left empty keeps its stored value. */
  save: () => Promise<void>
  /** Puts every field with a default back to it, unsaved. */
  restoreDefaults: () => void
  /** Drops the changes and ends editing. */
  cancelEdit: () => void
  runAction: (action: ModuleUiAction) => Promise<void>
}

export interface ModuleSheetModel {
  /** 已停用, 运行异常, 已启用 or 启动中. */
  statusText: string
  busy: boolean
  /** The settings section's title: the manifest's `ui.title`, else 设置. */
  configTitle: string
  /** Whether the module has settings or actions, and so the settings section. */
  hasConfig: boolean
  config: ModuleConfigModel
  /** Whether the module drives power through manual slots (`lab.power@1` without `discover`). */
  manualSlots: boolean
  detailItems: KvItem[]
  /** Installs the offered update. */
  update: () => void
  /** Ignores the offered update until a higher version comes. */
  ignoreUpdate: () => void
  /** 恢复提醒 for an ignored update. */
  restoreUpdateReminder: () => void
  /** 重新加载 the module's process. */
  reloadModule: () => void
  /** Asks for confirmation, then uninstalls the module and closes the sheet. */
  uninstall: () => void
}

export function useModuleSheet(module: ModuleInfo, options: {
  updateOffer: MarketModuleSourceOffer | null
  onClose: () => void
  onReload: () => Promise<void>
}): ModuleSheetModel {
  const { updateOffer, onClose, onReload } = options
  const { busy, run, toast, confirm } = useShell()
  const m = module.manifest
  const fields = useMemo(() => m.ui?.fields ?? [], [m.ui?.fields])
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields
  const fieldsKey = useMemo(
    () => fields.map(f => `${f.key}:${f.type}:${String(f.default ?? '')}`).join('|'),
    [fields],
  )
  const primaryFields = useMemo(() => fields.filter(f => !f.optional), [fields])
  const optionalFields = useMemo(() => fields.filter(f => f.optional), [fields])
  const actions = module.actions ?? m.ui?.actions ?? []
  const editMode = Boolean(m.ui?.editMode && fields.length > 0)

  const [values, setValues] = useState<Record<string, unknown>>({})
  const [savedValues, setSavedValues] = useState<Record<string, unknown>>({})
  const [secretsSet, setSecretsSet] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState(!editMode)
  const [loading, setLoading] = useState(fields.length > 0)
  const [actionResult, setActionResult] = useState<ModuleActionOutcome | null>(null)

  // Reset transient sheet state only when switching to another module or editMode changes.
  // Do NOT depend on `fields` array identity, which changes on every SSE/refresh poll and would wipe actionResult & unsaved edits.
  useEffect(() => {
    setActionResult(null)
    setEditing(!editMode)
  }, [m.id, editMode])

  useEffect(() => {
    let mounted = true
    const currentFields = fieldsRef.current
    if (currentFields.length === 0) {
      setLoading(false)
      return () => { mounted = false }
    }
    setLoading(true)
    api.moduleConfig(m.id)
      .then(res => {
        if (!mounted) return
        const next = formValues(currentFields, res.config, res.secretsSet)
        setValues(next.values)
        setSavedValues(next.values)
        setSecretsSet(next.stored)
      })
      .catch(error => {
        if (mounted) toast((error as Error).message, true)
      })
      .finally(() => {
        if (mounted) setLoading(false)
      })
    return () => { mounted = false }
  }, [m.id, fieldsKey, toast])

  const save = async () => {
    const patch: Record<string, unknown> = {}
    for (const f of fields) {
      if (f.type === 'password') {
        const val = String(values[f.key] ?? '')
        if (val !== '') patch[f.key] = val
      } else {
        patch[f.key] = values[f.key]
      }
    }
    await run('已保存', async () => {
      const res = await api.saveModuleConfig(m.id, patch)
      const next = formValues(fields, res.config, res.secretsSet)
      setValues(next.values)
      setSavedValues(next.values)
      setSecretsSet(next.stored)
      if (editMode) setEditing(false)
    })
  }

  const restoreDefaults = () => {
    const next: Record<string, unknown> = { ...values }
    for (const f of fields) {
      if (f.default !== undefined) next[f.key] = f.default
    }
    setValues(next)
  }

  const runAction = async (action: ModuleUiAction) => {
    setActionResult(null)
    await run(`${action.label}已完成`, async () => {
      const res = await api.runModuleAction(m.id, action.id)
      setActionResult({ label: action.label, ...formatActionResult(res) })
    })
  }

  const runAndReload = (label: string, fn: () => Promise<unknown>) => {
    void run(label, async () => {
      await fn()
      await onReload()
    })
  }

  return {
    statusText: moduleStatusText(module),
    busy,
    configTitle: m.ui?.title || '设置',
    hasConfig: fields.length > 0 || actions.length > 0,
    config: {
      primaryFields,
      optionalFields,
      actions,
      editMode,
      editing,
      loading,
      values,
      secretsSet,
      actionResult,
      canSave: fields.length > 0,
      startEdit: () => setEditing(true),
      setValue: (key, value) => setValues({ ...values, [key]: value }),
      save,
      restoreDefaults,
      cancelEdit: () => { setValues(savedValues); setEditing(false) },
      runAction,
    },
    manualSlots: isManualPowerModule(module),
    detailItems: moduleDetailItems(module),
    update: () => {
      if (!updateOffer) return
      runAndReload(`已更新 ${m.name}`, () => api.installModule({
        id: m.id,
        sourceId: updateOffer.sourceId,
        version: updateOffer.latestVersion,
      }))
    },
    ignoreUpdate: () => {
      if (!updateOffer) return
      runAndReload(`已忽略 ${m.name} v${updateOffer.latestVersion} 更新`, () => api.ignoreUpdates({ scope: 'module', id: m.id, version: updateOffer.latestVersion }))
    },
    restoreUpdateReminder: () => runAndReload('已恢复更新提醒', () => api.ignoreUpdates({ scope: 'clear', id: m.id })),
    reloadModule: () => runAndReload(`已重新加载 ${m.name}`, () => api.reloadModule(m.id)),
    uninstall: () => confirm({
      title: `卸载 ${m.name}`,
      body: module.installKind === 'local-link'
        ? '将解除本地链接并停止模块，不会删除你的本地源码目录。'
        : '将删除该模块并停止运行，模块提供的槽位与板子也会随之隐藏。',
      action: '卸载',
      danger: true,
      toastLabel: `已卸载 ${m.name}`,
      run: async () => {
        await api.uninstallModule(m.id)
        onClose()
        await onReload()
      },
    }),
  }
}
