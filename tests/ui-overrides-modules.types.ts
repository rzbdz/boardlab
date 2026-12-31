/**
 * Type test, checked by `pnpm run typecheck` and never run: a frontend overrides every part of the modules and settings
 * pages through `boardlab/ui`, reading the props each part documents.
 */
import { createElement as h } from 'react'
import * as ui from '../src/ui/frontend/sdk.ts'

const text = (...parts: Array<string | number | null | undefined>) => h('span', null, parts.filter(part => part !== null && part !== undefined).join(' '))
const act = (label: string, onClick: () => void) => h('button', { type: 'button', onClick }, label)

function MyModulesPage() {
  const page: ui.ModulesPageModel = ui.useModulesPage()
  const tab: ui.ModulesTab = page.tab
  return h('div', null,
    h(ui.ModulesHeader, { enabledCount: page.enabledCount }, act('同步', page.syncAll)),
    h(ui.ModulesTabs, { tabs: page.tabs, value: tab, onChange: page.setTab }),
    page.sheet && h(ui.ModuleSheet, { ...page.sheet, onClose: page.closeModule, onReload: page.reload }),
    page.pickerModule && h(ui.SourcePickerDialog, { module: page.pickerModule, onClose: page.closePicker, onInstall: page.installFromPicker }))
}

function MySettingsPage() {
  const frontends: ui.FrontendOption[] | null = ui.useFrontends()
  const update: ui.BoardlabUpdateModel = ui.useBoardlabUpdate()
  const sync: ui.ModuleSyncModel = ui.useModuleSync()
  return h('div', null,
    h(ui.SettingsHeader),
    h(ui.ModuleSyncSection, { sync }),
    frontends && h(ui.FrontendSection, { frontends }),
    h(ui.BoardlabUpdateSection, { update }))
}

export default ui.defineFrontend({
  components: {
    ModulesPage: MyModulesPage,
    ModulesHeader: ({ enabledCount, children }: ui.ModulesHeaderProps) => h('header', null, text(enabledCount), children),
    ModulesActions: (props: ui.ModulesActionsProps) => h('div', null,
      props.tab === 'sources' ? act('添加', props.onAddSource) : act(`更新 ${props.pendingUpdates}`, props.onUpdateAll),
      act('忽略', props.onIgnoreAll), act('同步', props.onSync), act('本地', props.onLocalInstall)),
    ModulesTabs: ({ tabs, value, onChange }: ui.ModulesTabsProps) => h('nav', null, tabs.map(tab => act(`${tab.label}${tab.key === value ? '*' : ''}${tab.count ?? ''}`, () => onChange(tab.key)))),
    ModuleCard: (props: ui.ModuleCardProps) => h('article', { onClick: props.onOpen },
      text(props.module.manifest.name, props.update?.latestVersion, props.localBadge?.label), act('切换', () => props.onToggle(!props.module.enabled))),
    InstalledModulesError: ({ error, retrying, onRetry }: ui.InstalledModulesErrorProps) => act(retrying ? '…' : error, onRetry),
    InstalledModulesEmpty: ({ onOpenMarket, onOpenLocal }: ui.InstalledModulesEmptyProps) => h('div', null, act('市场', onOpenMarket), act('本地', onOpenLocal)),
    MarketRow: ({ item, offer, action, busy, onInstall }: ui.MarketRowProps) => act(`${item.name} ${offer.sourceName} ${action} ${busy}`, onInstall),
    MarketLoading: () => text('加载'),
    MarketEmpty: ({ onOpenSources }: ui.MarketEmptyProps) => act('来源', onOpenSources),
    SourceRow: (props: ui.SourceRowProps) => h('div', null, text(props.name, props.address, props.syncLabel),
      act('同步', props.onSync), act('启用', () => props.onToggle(!props.source.enabled)), props.onEdit && act('编辑', props.onEdit), props.onRemove && act('删除', props.onRemove)),
    SourcesEmpty: ({ onAdd }: ui.SourcesEmptyProps) => act('添加', onAdd),
    ModuleCategoryTabs: ({ tabs, active, label, onSelect }: ui.ModuleCategoryTabsProps) => h('nav', { 'aria-label': label }, tabs.map(tab => act(`${tab.key}${tab.key === active ? '*' : ''} ${tab.count}`, () => onSelect(tab.key)))),
    ModuleSheetSummary: ({ module }: ui.ModuleSheetSummaryProps) => text(module.manifest.description, module.error),
    ModuleConfigSection: ({ moduleId, title, description, config, busy }: ui.ModuleConfigSectionProps) => h('form', null, text(moduleId, title, description, String(busy)),
      [...config.primaryFields, ...config.optionalFields].map(field => h(ui.ModuleField, {
        key: field.key, field, id: field.key, value: config.values[field.key], disabled: !config.editing,
        secretSet: Boolean(config.secretsSet[field.key]), onChange: value => config.setValue(field.key, value),
      })),
      act('保存', () => void config.save()), act('编辑', config.startEdit), act('默认', config.restoreDefaults), act('取消', config.cancelEdit)),
    ModuleConfigActions: ({ showSave, showEditActions, config, busy }: ui.ModuleConfigActionsProps) => h('div', null,
      showSave && act('保存', () => void config.save()), showEditActions && act('取消', config.cancelEdit),
      config.actions.map(action => act(`${action.label}${busy ? '…' : ''}`, () => void config.runAction(action)))),
    ModuleActionResult: ({ result }: ui.ModuleActionResultProps) => result.pre ? h('pre', null, result.text) : text(result.label, result.text),
    ModuleField: (props: ui.ModuleFieldProps) => h('input', { id: props.id, disabled: props.disabled, onChange: () => props.onChange(props.value) }),
    ModuleSwitchField: ({ field, value, onChange }: ui.ModuleFieldProps) => act(field.label, () => onChange(!value)),
    ModulePasswordField: ({ field, secretSet, onChange }: ui.ModuleFieldProps) => act(`${field.label} ${secretSet}`, () => onChange('')),
    ModuleTextareaField: ({ id, value, onChange }: ui.ModuleFieldProps) => h('textarea', { id, value: String(value ?? ''), onChange: () => onChange('') }),
    ModuleInputField: ({ field, id, value }: ui.ModuleFieldProps) => h('input', { id, type: field.type, defaultValue: String(value ?? '') }),
    ModuleUpdateSection: (props: ui.ModuleUpdateSectionProps) => h('div', null, text(props.updateOffer?.latestVersion, String(props.updateIgnored)),
      act('更新', props.onUpdate), act('忽略', props.onIgnore), act('提醒', props.onRestoreReminder), act('重载', props.onReloadModule)),
    ModuleDetails: ({ items }: ui.ModuleDetailsProps) => h('dl', null, items.map(item => text(item.label, String(item.value)))),
    ModuleDangerZone: ({ busy, onUninstall }: ui.ModuleDangerZoneProps) => act(busy ? '…' : '卸载', onUninstall),
    ModuleFileRow: ({ file, uploading, busy, onReplace, onRestore }: ui.ModuleFileRowProps) => h('div', null, text(file.label, String(uploading || busy)),
      h('input', { type: 'file', onChange: (event: { target: { files: FileList | null } }) => { const picked = event.target.files?.[0]; if (picked) onReplace(picked) } }), act('恢复', onRestore)),
    ManualSlotsDisabled: () => text('停用'),
    ManualSlotRow: ({ slot, board, busy, onEdit, onRemove }: ui.ManualSlotRowProps) => h('div', null, text(slot.slot, board?.name, String(busy)), act('编辑', onEdit), act('删除', onRemove)),
    ManualSlotForm: (props: ui.ManualSlotFormProps) => h('form', null, text(props.moduleId, props.editing, props.clash?.module, String(props.busy)),
      h('input', { value: props.values.slot, onChange: (event: { target: { value: string } }) => props.onChange({ slot: event.target.value }) }),
      act('提交', props.onSubmit), act('取消', props.onCancel)),
    SourceOfferOption: ({ offer, checked, current, onChoose }: ui.SourceOfferOptionProps) => act(`${offer.sourceName} ${checked} ${current}`, onChoose),
    SettingsPage: MySettingsPage,
    SettingsHeader: () => h('h1', null, '设置'),
    FrontendSection: ({ frontends }: ui.FrontendSectionProps) => h('ul', null, frontends.map(frontend => h(ui.FrontendRow, { key: frontend.id, frontend }))),
    FrontendRow: ({ frontend }: ui.FrontendRowProps) => h('a', { href: frontend.href }, frontend.name, frontend.current ? '（在用）' : ''),
    BoardlabUpdateSection: ({ update }: ui.BoardlabUpdateSectionProps) => h('section', null, text(update.channelHint, update.blockedReason, update.upgradeLabel),
      act(update.actionLabel, update.upgrade), act('忽略', update.ignore), act('提醒', update.restoreReminder), act('检查', update.check),
      update.offerPreview && act('预览', () => update.setChannel('preview'))),
    ModuleSyncSection: ({ sync }: ui.ModuleSyncSectionProps) => h('section', null, text(sync.minutesText, String(sync.minutesValid), String(sync.dirty)),
      act(sync.enabled ? '关' : '开', () => sync.setEnabled(!sync.enabled)), act('保存', sync.save), act('取消', sync.reset), act('同步', sync.syncNow)),
  },
})
