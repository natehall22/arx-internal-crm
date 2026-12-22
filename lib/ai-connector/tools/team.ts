/**
 * add_team_member (owner decision 2026-12-18): the ONE people/permissions change the AI may PREPARE. The person (an admin, owner
 * or regional manager: the Users screen's own door, `canAddTeamMembers`) approves it on /ai-changes/<id>; the save is
 * `createTeamMember` (lib/team-member-create.ts), the same writer the Users screen's Add User calls. No edit, deactivate or role
 * change tools exist, on purpose.
 *
 * Narrower than the screen, never wider:
 *   - roles: the screen's Role list for this company (`USER_ROLE_CHOICES` + `roleOffered`) MINUS admin, owner and operations (full
 *     access / payroll admin: PAYROLL_ADMIN_ROLES is never handed out by an AI) and the bare `custom` base role;
 *   - ANY role, built-in or custom, whose resolved permissions (the app's resolver, `resolveEffectivePermissionNames`) give full
 *     access or any admin:* / people / team management permission is refused, whoever asks (e.g. regional managers, who add
 *     people); a role carrying a money permission only when the caller is the owner (the money-permission guard's rule);
 *   - a custom role (by its name) only when the caller is an admin / owner; a role whose grants cannot be read is refused;
 *   - no extra permissions, presets, team, region or manager: those stay on the Users screen.
 * The AI never chooses a password: the person is made with a random one nobody sees, and on Approve an email goes to them with a
 * link to set their own (`sendPasswordResetEmail`, the one reset-link sender). Another company's sign-in with the same email is
 * never named ("contact support"); only this company's own people are looked up.
 */
import { randomBytes } from 'crypto'
import { z } from 'zod'

import { writeTool } from '@/lib/ai-connector/changes'
import { ToolError, type ChangePreview, type ToolContext } from '@/lib/ai-connector/tools/types'
import { escapeHtml } from '@/lib/html'
import { getOrgBrandResult } from '@/lib/org-brand'
import { OWNER_ONLY_MONEY_PERMISSIONS, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { actorIsOwner } from '@/lib/money-permission-guard'
import { loadOrgFeatures } from '@/lib/org-features'
import { getRoleDisplayName, isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { sendPasswordResetEmail } from '@/lib/password-reset-email'
import { roleOffered, USER_ROLE_CHOICES } from '@/lib/role-presets'
import { orgDb } from '@/lib/supabase/org-db'
import { canAddTeamMembers, createTeamMember } from '@/lib/team-member-create'
import { defaultsToNoLogin } from '@/lib/crm-login-rule'
import type { UserRole } from '@/lib/types/database'

/** Roles an AI never hands out, whoever asks: full access, payroll admin, and the empty `custom` base role. */
export const AI_UNASSIGNABLE_ROLES: readonly string[] = ['admin', 'owner', 'operations', 'custom']

const REFUSED = 'Only an admin, owner or regional manager can add people in the app, so the AI cannot either.'
const EMAIL_UNUSABLE = 'This email cannot be used for a new person here. Use a different email, or contact support if they already sign in somewhere else.'

// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').trim()
const text = (max: number, min = 1) => z.string().max(max * 4).transform(clean).pipe(z.string().min(min).max(max))

export const addTeamMemberSchema = z
  .object({
    full_name: text(120),
    email: z.string().trim().toLowerCase().pipe(z.string().email().max(254)),
    role: text(80),
    phone: text(40, 0).optional(),
    /** false = no CRM login (pay emails only, e.g. a crew member the lead clocks in): no invite email, cannot sign in. */
    sign_in: z.boolean().optional(),
    /** A Field Tech who leads a crew (signs in, clocks the crew). Only used for the sign-in default. */
    crew_lead: z.boolean().optional(),
  })
  .strict()
type Args = z.infer<typeof addTeamMemberSchema>

/** `%`, `_` and `\` are wildcards to ilike: escape them so the match is exact (case-insensitive). */
const exactIlike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

type ResolvedRole = { role: string; customRoleId: string | null; label: string }

function gate(ctx: ToolContext) {
  if (!ctx.profile || ctx.profile.org_id !== ctx.orgId || !canAddTeamMembers(ctx.profile.role)) throw new ToolError('denied', REFUSED, 'no_permission')
}

/** Full access, or managing people / teams / roles / settings: never handed out by an AI, whoever approves. */
const MANAGES_PEOPLE_OR_SETTINGS = new Set(['users:create', 'users:edit', 'users:edit_roles', 'users:deactivate', 'users:manage_all', 'users:manage_region', 'users:manage_team', 'teams:create', 'teams:edit', 'teams:delete', 'teams:manage', 'teams:manage_members'])
const managesPeopleOrSettings = (name: string) => name.startsWith('admin:') || MANAGES_PEOPLE_OR_SETTINGS.has(name)

/**
 * What a custom role would give the new person. Its grants are read with every error checked (any failed read = 'unreadable',
 * refused), and the app's own resolver (`resolveEffectivePermissionNames`, as a person on that role with no extra grants) says
 * whether it is full access.
 */
async function customRoleVerdict(ctx: ToolContext, customRoleId: string): Promise<Verdict> {
  const { data: rps, error: rpErr } = await ctx.admin.from('role_permissions').select('permission_id').eq('role_id', customRoleId)
  if (rpErr) return 'unreadable'
  const ids = ((rps ?? []) as Array<{ permission_id: string | null }>).map((r) => r.permission_id).filter((x): x is string => !!x)
  let names: string[] = []
  if (ids.length) {
    const { data: perms, error: pErr } = await ctx.admin.from('permissions').select('id, name').in('id', ids)
    if (pErr) return 'unreadable'
    const rows = (perms ?? []) as Array<{ id: string; name: string | null }>
    // A grant whose permission row cannot be named is not assumed harmless.
    if (rows.length !== new Set(ids).size) return 'unreadable'
    names = rows.map((r) => String(r.name ?? ''))
  }
  return verdictOf(names, await resolveEffectivePermissionNames(ctx.admin, NO_PERSON_YET, { role: 'custom', custom_role_id: customRoleId }))
}

/** A built-in role: what the app's own resolver gives a person on it (the legacy role matrix), with no extra grants. */
async function builtInRoleVerdict(ctx: ToolContext, role: string): Promise<Verdict> {
  return verdictOf([], await resolveEffectivePermissionNames(ctx.admin, NO_PERSON_YET, { role, custom_role_id: null }))
}

type Verdict = 'manages' | 'money' | 'ok' | 'unreadable'
/** Strictest answer wins: 'manages' (full access / admin:* / people or team management) > 'money' > 'ok'. */
function verdictOf(granted: string[], resolved: { fullAccess: boolean; permissionNames: ReadonlySet<string> }): Verdict {
  // No real person yet: NO_PERSON_YET has no per-person grants or denials, so `resolved` is exactly what the role itself gives.
  const all = [...granted, ...Array.from(resolved.permissionNames)]
  if (resolved.fullAccess || all.some(managesPeopleOrSettings)) return 'manages'
  const money = OWNER_ONLY_MONEY_PERMISSIONS as readonly string[]
  if (all.some((n) => money.includes(n))) return 'money'
  return 'ok'
}
const NO_PERSON_YET = '00000000-0000-0000-0000-000000000000'

/** The same refusal for a built-in or a custom role. */
async function refuseByVerdict(ctx: ToolContext, label: string, verdict: Verdict): Promise<void> {
  if (verdict === 'unreadable') throw new ToolError('unavailable', 'The role\u2019s permissions could not be checked, so nothing was prepared. Try again, or add this person on the Users screen.', 'role_unreadable')
  if (verdict === 'manages') {
    throw new ToolError('denied', `The ${label} role includes full access or managing people, teams, roles or settings, which the AI never hands out. Add them on the Users screen yourself.`, 'role_admin_power')
  }
  if (verdict === 'money' && !(await actorIsOwner(ctx.admin, ctx.userId))) {
    throw new ToolError('denied', `The ${label} role includes money access, which only the owner can give. The owner can approve it, or add them on the Users screen.`, 'role_money')
  }
}

async function resolveRole(ctx: ToolContext, asked: string): Promise<ResolvedRole> {
  const norm = asked.toLowerCase().trim()
  const slug = norm.replace(/[\s-]+/g, '_')
  const callerIsAdmin = isOrgSuperuserRoleSlug(ctx.profile.role)
  const features = await loadOrgFeatures(ctx.admin, ctx.orgId)
  const offered = USER_ROLE_CHOICES.filter((r) => roleOffered(r, features) && !AI_UNASSIGNABLE_ROLES.includes(r))

  const builtIn = [...USER_ROLE_CHOICES, 'owner'].find((r) => r === slug || getRoleDisplayName(r as UserRole).toLowerCase() === norm)
  if (builtIn) {
    if (AI_UNASSIGNABLE_ROLES.includes(builtIn)) {
      throw new ToolError('denied', `The AI cannot give the ${getRoleDisplayName(builtIn as UserRole)} role (full access or payroll). Add this person on the Users screen yourself.`, 'role_not_assignable')
    }
    if (!offered.includes(builtIn as (typeof offered)[number])) throw new ToolError('bad_input', `The ${getRoleDisplayName(builtIn as UserRole)} role is not used in this company.`, 'role_not_offered')
    await refuseByVerdict(ctx, getRoleDisplayName(builtIn as UserRole), await builtInRoleVerdict(ctx, builtIn))
    return { role: builtIn, customRoleId: null, label: getRoleDisplayName(builtIn as UserRole) }
  }

  const db = orgDb(ctx.admin, ctx.orgId)
  const { data: customs } = await db.from('custom_roles').select('id, display_name').ilike('display_name', exactIlike(asked.trim())).limit(2)
  const rows = (customs ?? []) as Array<{ id: string; display_name: string }>
  if (rows.length === 1) {
    const custom = rows[0]
    if (!callerIsAdmin) throw new ToolError('denied', 'Only an admin or owner can give a custom role through the AI. Add this person on the Users screen.', 'custom_role_admin_only')
    await refuseByVerdict(ctx, custom.display_name, await customRoleVerdict(ctx, custom.id))
    // Access comes only from the custom role: the `custom` base role holds nothing of its own (lib/permissions.ts).
    return { role: 'custom', customRoleId: custom.id, label: custom.display_name }
  }

  // Only the built-in roles the AI would actually give (no people/team management; money ones only for the owner).
  const isOwner = await actorIsOwner(ctx.admin, ctx.userId)
  const givable: string[] = []
  for (const r of offered) {
    const v = await builtInRoleVerdict(ctx, r)
    if (v === 'ok' || (v === 'money' && isOwner)) givable.push(r)
  }
  let names = givable.map((r) => getRoleDisplayName(r as UserRole))
  if (callerIsAdmin) {
    const { data: all } = await db.from('custom_roles').select('display_name').order('display_name').limit(30)
    names = names.concat(((all ?? []) as Array<{ display_name: string }>).map((r) => r.display_name))
  }
  throw new ToolError('bad_input', `No role called "${asked.slice(0, 80)}". Roles the AI can give: ${names.join(', ')}.`, rows.length > 1 ? 'role_ambiguous' : 'role_unknown')
}

/** sign_in given = that; else the Users screen's own default (lib/crm-login-rule.ts). */
const signsIn = (a: Args, role: ResolvedRole) => a.sign_in ?? !defaultsToNoLogin({ role: role.role, crewLead: a.crew_lead === true })

async function prepareAdd(ctx: ToolContext, a0: Args): Promise<{ preview: ChangePreview; role: ResolvedRole; a: Args }> {
  gate(ctx)
  const role = await resolveRole(ctx, a0.role)
  const a: Args = { ...a0, sign_in: signsIn(a0, role) }
  // Only this company's own people: a sign-in elsewhere is never looked up or named here.
  const { data: same } = await orgDb(ctx.admin, ctx.orgId).from('users').select('id, active').ilike('email', exactIlike(a.email)).limit(1)
  const existing = ((same ?? []) as Array<{ id: string; active: boolean | null }>)[0]
  if (existing) {
    throw new ToolError('bad_input', existing.active === false ? 'Someone with this email is already in your company but switched off. Turn them back on on the Users screen.' : 'Someone with this email is already on your team.', 'already_member')
  }
  return {
    role,
    a,
    preview: {
      title: 'Add a team member',
      lines: [
        { label: 'Name', value: a.full_name },
        { label: a.sign_in === false ? 'Email (pay emails)' : 'Email (their sign-in)', value: a.email },
        ...(a.phone ? [{ label: 'Phone', value: a.phone }] : []),
        { label: 'Role', value: role.label },
        a.sign_in === false
          ? { label: 'CRM login', value: 'None. They cannot sign in and no invite is sent. An owner can turn on a login later on the Users screen.' }
          : { label: 'Invite email', value: `When you tap Approve, an email goes to ${a.email} with a link to set their password and sign in. Nothing else is sent.` },
      ],
      links: [{ label: 'Open Users', path: '/admin/users' }],
      recordIds: role.customRoleId ? [role.customRoleId] : [],
      warnings: [`They get the access of the ${role.label} role only. No extra permissions, team, region or manager are set; change those on the Users screen.`],
    },
  }
}

export const addTeamMemberTool = writeTool({
  name: 'add_team_member',
  title: 'Add a team member',
  description:
    'Adds a new person (employee / user) to the company so they can sign in to the CRM, with one role. Give their full name, email, a role by its name (for example "Sales Rep", "Sales Manager", or a custom role name) and optionally a phone. Admin, owner and operations roles cannot be given by the AI. On approval they get an email to set their own password. Set sign_in to false for someone who should NOT sign in (for example a crew member the crew lead clocks in): no invite is sent and their email is used only for pay emails.',
  inputSchema: {
    type: 'object',
    properties: {
      full_name: { type: 'string', maxLength: 120 },
      email: { type: 'string', maxLength: 254 },
      role: { type: 'string', maxLength: 80, description: 'Role name as shown on the Users screen, e.g. "Sales Rep".' },
      phone: { type: 'string', maxLength: 40 },
      sign_in: { type: 'boolean', description: 'false = no CRM login (pay emails only), no invite email. Left out: a Field Tech who is not a crew lead gets none, everyone else gets one.' },
      crew_lead: { type: 'boolean', description: 'For a Field Tech: true if they lead a crew (they sign in and clock the crew).' },
    },
    required: ['full_name', 'email', 'role'],
    additionalProperties: false,
  },
  schema: addTeamMemberSchema,
  write: {
    async prepare(ctx, a) {
      return (await prepareAdd(ctx, a)).preview
    },
    async apply(ctx, a0) {
      const { role, a } = await prepareAdd(ctx, a0)
      const made = await createTeamMember(
        ctx.admin,
        { userId: ctx.userId, profile: ctx.profile },
        // A random password nobody sees; the person sets their own from the invite email (or, with sign_in false, never signs in).
        { email: a.email, ...(a.sign_in === false ? { no_login: true } : { password: randomBytes(24).toString('base64url') }), full_name: a.full_name, phone: a.phone || null, role: role.role, custom_role_id: role.customRoleId }
      )
      if (!made.ok) {
        if (made.reason === 'forbidden' || made.reason === 'admin_only') throw new ToolError('denied', REFUSED, made.reason)
        if (made.reason === 'email_taken') throw new ToolError('bad_input', EMAIL_UNUSABLE, 'email_taken')
        throw new ToolError('bad_input', 'The person could not be added. Try again on the Users screen.', made.reason)
      }
      if (a.sign_in === false) {
        return { summary: 'Team member added with no CRM login. No invite was sent; their email is used for pay emails.', links: [{ label: 'Open Users', path: '/admin/users' }], recordIds: [made.userId] }
      }
      // The person is saved; a mail failure is told, never undone (they can be sent a reset from the Users screen).
      let invited = false
      try {
        const brand = await getOrgBrandResult(ctx.admin, ctx.orgId)
        const company = brand.ok && brand.brand.name.trim() ? brand.brand.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : ''
        const sent = await sendPasswordResetEmail(ctx.admin, {
          orgId: ctx.orgId,
          email: a.email,
          subject: company ? `You have been added to ${company}` : 'You have been added to the team',
          button: 'Set your password',
          intro: `You have been added to ${company ? escapeHtml(company) : 'your company\u2019s'} team in the CRM. Use the button below to set your password, then sign in.`,
          // Supabase sets one link lifetime for the whole project (no per-link expiry), so the way back is Forgot password.
          note: 'This link expires in 1 hour. After that, use \u201cForgot password\u201d on the sign-in page with this email to get a new one.',
        })
        invited = sent.ok
      } catch (e) {
        console.error('[ai-connector] add_team_member: invite email failed', e instanceof Error ? e.message : e)
      }
      return {
        // Fixed words only: this summary reaches the AI unfenced (confirm_change).
        summary: invited ? 'Team member added. An email was sent to them to set their password.' : 'Team member added, but the invite email could not be sent. Use "Send password reset" for them on the Users screen.',
        links: [{ label: 'Open Users', path: '/admin/users' }],
        recordIds: [made.userId],
      }
    },
  },
})
