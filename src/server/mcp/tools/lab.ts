import { asOptionalBoolean, toolOk } from '../args.ts'
import type { McpToolEntry } from '../types.ts'

export const labTools: McpToolEntry[] = [
  {
    definition: {
      name: 'boardlab_updates',
      description: 'Inspect BoardLab self-update status (stable tag or preview main channel) and available module updates.',
      inputSchema: {
        type: 'object',
        properties: {
          check: { type: 'boolean', description: 'If true, actively query remote git/registries before returning (default false uses cached check)' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: async (args, ctx) => {
      const check = asOptionalBoolean(args.check) ?? false
      const summary = check
        ? await ctx.service.checkUpdates(ctx.session.holder, { syncSources: true })
        : ctx.service.updatesSummary()
      return toolOk(summary)
    },
  },
  {
    definition: {
      name: 'boardlab_modules',
      description: 'List installed BoardLab modules, their version, enabled/running state, capabilities, and any dynamic MCP tools they provide.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (_args, ctx) => {
      const modules = ctx.service.modules()
      return toolOk({ modules })
    },
  },
]
