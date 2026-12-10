import type { UpdatesSummary } from '../../shared/types.ts'
import { BoardError } from '../service.ts'
import type { McpToolResult } from './types.ts'

export function asString(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new BoardError('invalid', `参数 ${name} 必须是非空字符串`)
  return v.trim()
}

export function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

export function asOptionalNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

export function asOptionalBoolean(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

export function asStringArray(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length === 0 || !v.every(item => typeof item === 'string' && item.trim())) {
    throw new BoardError('invalid', `参数 ${name} 必须是非空字符串数组`)
  }
  return v.map(item => String(item).trim())
}

export function formatUpdateNotice(updates: UpdatesSummary): string | null {
  const parts: string[] = []
  if (updates.hasBoardlabUpdate) {
    if (updates.boardlab.status === 'undeployed') {
      const target = updates.boardlab.sourceCommit ?? updates.boardlab.latestVersion ?? '最新提交'
      parts.push(`BoardLab 源码已是最新（${target}），但尚未部署`)
    } else if (updates.boardlab.latestVersion) {
      parts.push(`BoardLab (${updates.boardlab.channel}) 有新版本 ${updates.boardlab.latestVersion} 可用`)
    }
  }
  if (updates.pendingModuleCount > 0) {
    parts.push(`${updates.pendingModuleCount} 个模块有新版本可用`)
  }
  return parts.length ? `${parts.join('；')}（可调用 boardlab_updates 查看详情）` : null
}

export function toolOk(data: unknown, textOverride?: string): McpToolResult {
  const structured = data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : { value: data }
  return {
    content: [{ type: 'text', text: textOverride ?? JSON.stringify(data, null, 2) }],
    structuredContent: structured,
  }
}

export function toolErr(error: unknown): McpToolResult {
  if (error instanceof BoardError) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[${error.code}] ${error.message}` }],
    }
  }
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
  }
}
