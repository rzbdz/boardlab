import { toolOk } from '../args.ts'
import { tokenFor } from '../sessions.ts'
import type { DynamicToolAdapter, McpToolContext, McpToolDefinition, McpToolEntry, McpToolResult } from '../types.ts'

export function listModuleTools(
  adapter: DynamicToolAdapter | undefined,
  builtinNames: ReadonlySet<string>,
): McpToolDefinition[] {
  const dynamic = adapter?.listTools() ?? []
  return dynamic.filter(t => !builtinNames.has(t.name))
}

export function moduleToolEntries(
  adapter: DynamicToolAdapter | undefined,
  builtinNames: ReadonlySet<string>,
): McpToolEntry[] {
  return listModuleTools(adapter, builtinNames).map(definition => ({
    definition,
    readOnly: definition.annotations?.readOnlyHint === true,
    run: async (args, ctx) => {
      const result = await callModuleTool(adapter, definition.name, args, ctx)
      if (!result) throw new Error(`Module tool unavailable: ${definition.name}`)
      return result
    },
  }))
}

export function computeModuleToolSignature(adapter?: DynamicToolAdapter): string {
  const dynamic = adapter?.listTools() ?? []
  return dynamic.map(t => `${t.name}:${t.description}`).sort().join('|')
}

export async function callModuleTool(
  adapter: DynamicToolAdapter | undefined,
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): Promise<McpToolResult | null> {
  if (!adapter) return null
  const boardArg = typeof args.board === 'string' && args.board.trim() ? args.board.trim() : null
  const token = boardArg ? tokenFor(ctx.session, boardArg) : null
  const promise = adapter.callTool(name, args, { holder: ctx.session.holder, token }, ctx.signal)
  if (promise === null) return null
  const res = await promise
  return toolOk(res)
}
