/**
 * find_contact: the company Directory, read-only. The same loader as /directory (lib/directory-db.ts), so a person finds exactly the
 * phone numbers their own Directory page shows: nothing wider.
 */
import { z } from 'zod'

import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { searchDirectory } from '@/lib/directory'
import { loadDirectory } from '@/lib/directory-db'
import { ToolError, type McpTool } from '@/lib/ai-connector/tools/types'

const schema = z.object({ query: z.string().trim().min(2).max(80) }).strict()
const LIMIT = 10
const fenced = (v: string | null) => (v ? wrapUntrusted(v, 200) : null)

export const findContact: McpTool = {
  name: 'find_contact',
  title: 'Find a phone number',
  description: 'Look up a phone number or email in the company directory: staff, crews and subs, suppliers, builders and referral partners (not customers; use find_customer). Returns up to 10 matches, only what this person can see.',
  inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 80, description: 'Name, company, role or phone number' } }, required: ['query'], additionalProperties: false },
  schema,
  readOnly: true,
  run: async (ctx, args: z.infer<typeof schema>) => {
    const directory = await loadDirectory(ctx.admin, ctx.profile, ctx.userId)
    if (!directory) throw new ToolError('denied')
    const found = searchDirectory(directory.entries, args.query)
    const shown = found.slice(0, LIMIT)
    return {
      data: {
        results: shown.map((e) => ({ type: e.kind, name: fenced(e.name), detail: fenced(e.detail), phone: fenced(e.phone), email: fenced(e.email), ...(e.note ? { note: fenced(e.note) } : {}) })),
        more: found.length > shown.length,
        ...(directory.failed.length ? { not_loaded: directory.failed } : {}),
      },
      recordIds: shown.map((e) => e.id.split(':')[1].replace(/^legacy-/, '')),
    }
  },
}
