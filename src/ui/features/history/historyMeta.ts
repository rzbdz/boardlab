/** Metadata and helpers for the temporary History page. */
import type { Lease, Scan } from '../../../shared/types.ts'

export type HistoryGroupId = 'all' | 'lease' | 'control' | 'boot' | 'scan' | 'module'

export interface GroupMeta {
  id: Exclude<HistoryGroupId, 'all'>
  label: string
  description: string
  kinds: readonly string[]
}

export const ACTION_GROUPS: readonly GroupMeta[] = [
  { id: 'lease', label: '租约与排队', description: '开发板拿锁、放锁、排队与抢锁记录', kinds: ['lock', 'unlock', 'queue', 'unqueue', 'steal'] },
  { id: 'control', label: '电源与控制', description: '复位、进入 fastboot、HA 与自定义槽位控制', kinds: ['reset', 'fastboot', 'slot-save', 'slot-remove', 'slots-confirm', 'slots-sync', 'ha-config', 'ha-test'] },
  { id: 'boot', label: '启动与串口', description: '内存启动、固件加载与串口命令输入', kinds: ['boot', 'stage', 'send', 'image', 'image-remove'] },
  { id: 'scan', label: '扫描与资产', description: '一键扫描、拓扑建议应用与板卡/实验室资产变更', kinds: ['scan', 'scan-end', 'scan-cancel', 'proposal-apply', 'proposal-reject', 'add', 'remove', 'edit', 'lab-config', 'lab-test', 'lab-sync', 'lab-add', 'lab-remove'] },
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

export const ACTIONS: Record<string, string> = {
  lock: '拿锁', unlock: '放锁', queue: '排队', unqueue: '退出排队', steal: '抢锁', reset: '复位', fastboot: '进入 fastboot',
  send: '串口输入', stage: '加载镜像', boot: '内存启动', scan: '开始扫描', 'scan-end': '扫描结束',
  'scan-cancel': '取消扫描', 'proposal-apply': '应用建议', 'proposal-reject': '拒绝建议', 'ha-config': '配置 HA', 'ha-test': '验证 HA',
  'slots-confirm': '确认槽位', 'slots-sync': '同步槽位', 'slot-save': '保存自定义槽位', 'slot-remove': '删除自定义槽位',
  image: '登记镜像', 'image-remove': '移除镜像', add: '登记板子', remove: '移除板子', edit: '编辑板子',
  'lab-config': '配置实验室', 'lab-test': '验证实验室', 'lab-sync': '实验室板子变动', 'lab-add': '添加实验室板子', 'lab-remove': '去掉实验室板子',
  'module-config': '配置模块', 'module-toggle': '切换模块', 'module-enable': '启用模块', 'module-disable': '禁用模块', 'module-action': '模块动作',
  'module-install': '安装模块', 'module-uninstall': '卸载模块', 'module-reload': '重载模块',
  'module-file-upload': '上传模块文件', 'module-file-restore': '恢复默认文件',
  'module-source-save': '保存模块源', 'module-source-remove': '删除模块源', 'module-source-sync': '同步模块源',
}

export const SCAN_STATUS: Record<Scan['status'], string> = { running: '进行中', done: '完成', failed: '失败', cancelled: '已取消' }
export const LEASE_STATUS: Record<Lease['status'], string> = { held: '使用中', released: '已释放', stolen: '被抢' }

const KIND_TO_GROUP = new Map<string, GroupMeta>()
for (const g of ACTION_GROUPS) {
  for (const k of g.kinds) KIND_TO_GROUP.set(k, g)
}

export function actionGroupOf(kind: string): GroupMeta {
  return KIND_TO_GROUP.get(kind) ?? ACTION_GROUPS[3]!
}

export function dateBucket(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const dayKey = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000))
  const target = dayKey(d)
  if (target === today) return `今天 · ${target}`
  if (target === yesterday) return `昨天 · ${target}`
  return target
}

export function downloadFile(filename: string, content: string, mime: string) {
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
