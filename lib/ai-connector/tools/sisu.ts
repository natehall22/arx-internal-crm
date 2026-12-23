/**
 * Sisu Phase 2 through the person's own AI: these tools only PREPARE (preview + review link); the PERSON approves in the
 * CRM, and the save is the same ONE function the screen calls (`createContest`, `actOnRedemption`) with its own
 * permission check and audit row. Never here: cash on a contest (pay amounts come from the contest form, never from AI),
 * handing out a prize or taking points off.
 */
import { z } from 'zod'

import { writeTool } from '@/lib/ai-connector/changes'
import { ToolError, ID, type ChangePreview, type ToolContext } from '@/lib/ai-connector/tools/types'
import { CONTEST_FORMAT_LABELS, CONTEST_METRIC_LABELS, ordinal } from '@/lib/sisu-contest-rules'
import { orgDb } from '@/lib/supabase/org-db'

const link = (label: string, path: string) => ({ label, path })
const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

async function sisuGate(ctx: ToolContext) {
  const { isOrgFeatureOn } = await import('@/lib/org-features-server')
  if (!(await isOrgFeatureOn(ctx.orgId, 'incentives'))) throw new ToolError('unavailable', 'Sisu is turned off for this company.', 'feature_off')
  const { contestsAvailable, CONTESTS_UNAVAILABLE } = await import('@/lib/sisu-contests-db')
  if (!(await contestsAvailable(ctx.admin, ctx.orgId))) throw new ToolError('unavailable', CONTESTS_UNAVAILABLE, 'not_migrated')
}
const actorOf = (ctx: ToolContext) => {
  const p = ctx.profile as unknown as { id: string; role: string | null; is_super_admin?: boolean | null; active?: boolean | null }
  return { id: ctx.userId, role: p.role, is_super_admin: p.is_super_admin ?? null, active: p.active ?? null }
}

const contestSchema = z
  .object({
    name: z.string().min(1).max(80),
    format: z.enum(['blitz', 'h2h', 'team', 'season']),
    metric: z.enum(['doors', 'contacts', 'set', 'sat', 'sales']),
    starts_at: z.string().regex(LOCAL_DT),
    ends_at: z.string().regex(LOCAL_DT),
    entrant_ids: z.array(z.string().regex(ID)).max(200).optional(),
    team_manager_ids: z.array(z.string().regex(ID)).max(6).optional(),
    rewards: z.array(z.object({ place: z.number().int().min(1).max(5), points: z.number().int().min(0).max(100000).optional(), prize: z.string().max(80).optional() }).strict()).max(5).optional(),
  })
  .strict()

export const createContestTool = writeTool({
  name: 'create_contest',
  title: 'Set up a Sisu contest',
  description:
    'Sets up a sales contest (blitz, rep vs rep, team vs team, or season) on doors, contacts, appointments set, appointments sat or sales, with points and prizes for places. Times are the company\'s local wall clock, YYYY-MM-DDTHH:mm. No cash: cash rewards are set in the app by an owner or admin.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 80 },
      format: { type: 'string', enum: ['blitz', 'h2h', 'team', 'season'] },
      metric: { type: 'string', enum: ['doors', 'contacts', 'set', 'sat', 'sales'] },
      starts_at: { type: 'string', description: 'Local start, YYYY-MM-DDTHH:mm' },
      ends_at: { type: 'string', description: 'Local end, YYYY-MM-DDTHH:mm' },
      entrant_ids: { type: 'array', items: { type: 'string' }, description: 'People (rep vs rep: exactly two). Leave out = everyone the person may include.' },
      team_manager_ids: { type: 'array', items: { type: 'string' }, description: 'Team vs team: the managers whose teams compete.' },
      rewards: { type: 'array', items: { type: 'object', properties: { place: { type: 'integer' }, points: { type: 'integer' }, prize: { type: 'string' } }, required: ['place'], additionalProperties: false } },
    },
    required: ['name', 'format', 'metric', 'starts_at', 'ends_at'],
    additionalProperties: false,
  },
  schema: contestSchema,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      await sisuGate(ctx)
      const { planContest } = await import('@/lib/sisu-contests-db')
      const plan = await planContest(ctx.admin, ctx.orgId, actorOf(ctx), { ...a, rewards: (a.rewards ?? []).map((r) => ({ ...r, cash: null })) })
      if (!plan.ok) throw new ToolError(plan.status === 403 ? 'denied' : 'bad_input', plan.error, 'contest_refused')
      const p = plan.input
      // Who, by name (a count would hide the one person who should not be there). Sorted, so prepare and Approve read the same.
      const nameOf = (id: string | null) => (id ? plan.names.get(id) ?? 'Unknown' : null)
      const who = plan.entrants.map((e) => `${nameOf(e.userId)}${e.teamManagerId ? ` (team ${nameOf(e.teamManagerId)})` : ''}`).sort((x, y) => x.localeCompare(y))
      return {
        title: 'Set up a contest',
        lines: [
          { label: 'Name', value: p.name },
          { label: 'Format', value: CONTEST_FORMAT_LABELS[p.format] },
          { label: 'Counts', value: CONTEST_METRIC_LABELS[p.metric] },
          { label: 'Window', value: `${a.starts_at.replace('T', ' ')} → ${a.ends_at.replace('T', ' ')} (${plan.zone})` },
          { label: 'People in', value: `${who.length}: ${who.join(', ')}` },
          ...p.rewards.map((r) => ({ label: `${ordinal(r.place)} place`, value: [r.points ? `${r.points} points` : null, r.prize].filter(Boolean).join(' · ') })),
        ],
        links: [link('Contests', '/sisu/contests')],
        recordIds: [],
        warnings: ['Everyone in it gets a push when it starts. No cash: an owner or admin adds cash in the app.'],
      }
    },
    async apply(ctx, a) {
      await sisuGate(ctx)
      const { createContest } = await import('@/lib/sisu-contests-db')
      const r = await createContest(ctx.admin, ctx.orgId, actorOf(ctx), { ...a, rewards: (a.rewards ?? []).map((x) => ({ ...x, cash: null })) })
      if (!r.ok) throw new ToolError(r.status === 403 ? 'denied' : 'bad_input', r.error, 'contest_refused')
      return { summary: `Contest set up (${r.entrants} in).`, links: [link('Open the contest', `/sisu/contests/${r.id}`)], recordIds: [r.id] }
    },
  },
})

const approveSchema = z.object({ request_id: z.string().regex(ID) }).strict()

export const approvePrizeRequestTool = writeTool({
  name: 'approve_prize_request',
  title: 'Approve a prize-store request',
  description: 'Approves a rep\'s prize-store request (owner only). Points come off only when the owner marks it handed out in the app.',
  inputSchema: { type: 'object', properties: { request_id: { type: 'string' } }, required: ['request_id'], additionalProperties: false },
  schema: approveSchema,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      await sisuGate(ctx)
      const { mayRunStore } = await import('@/lib/sisu-store-db')
      if (!mayRunStore(actorOf(ctx))) throw new ToolError('denied', 'Only the owner approves prize requests.', 'not_owner')
      const { data } = await orgDb(ctx.admin, ctx.orgId).from('sisu_prize_redemptions').select('id, user_id, item_name, points, status').eq('id', a.request_id).maybeSingle()
      const r = data as { id: string; user_id: string; item_name: string; points: number; status: string } | null
      if (!r) throw new ToolError('not_found')
      if (r.status !== 'requested') throw new ToolError('bad_input', `That request is ${r.status.replace('_', ' ')}.`, 'not_requested')
      const { data: asker } = await orgDb(ctx.admin, ctx.orgId).from('users').select('full_name').eq('id', r.user_id).maybeSingle()
      return { title: 'Approve a prize request', lines: [{ label: 'Asked for by', value: (asker as { full_name: string | null } | null)?.full_name || 'Unknown' }, { label: 'Prize', value: r.item_name }, { label: 'Points', value: r.points > 0 ? String(r.points) : 'None (won in a heat)' }], links: [link('Prize store', '/sisu/store/manage')], recordIds: [r.id] }
    },
    async apply(ctx, a) {
      await sisuGate(ctx)
      const { actOnRedemption } = await import('@/lib/sisu-store-db')
      const r = await actOnRedemption(ctx.admin, ctx.orgId, actorOf(ctx), a.request_id, 'approve')
      if (!r.ok) throw new ToolError(r.status === 404 ? 'not_found' : r.status === 403 ? 'denied' : 'bad_input', r.error, 'redemption_refused')
      return { summary: 'Prize request approved (hand it out in the app).', links: [link('Prize store', '/sisu/store/manage')], recordIds: [a.request_id] }
    },
  },
})
