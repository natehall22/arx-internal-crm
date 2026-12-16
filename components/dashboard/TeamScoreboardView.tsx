import type { Ref } from 'react'

import { CountTo } from '@/components/ui/count-to'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { roofingOr, sitsLabel, type ClientOrgProfile } from '@/lib/org-profile'

/** Which stacks a viewer's scoreboard shows (managers see both; a setter the setter stack; everyone else the closer stack). */
export function scoreboardFlags(role: string | null | undefined): { isManager: boolean; showSetterStack: boolean; showCloserStack: boolean } {
  const r = String(role ?? '')
  const isManager = r === 'admin' || r === 'regional_manager' || r === 'sales_manager'
  return { isManager, showSetterStack: isManager || isSetterLikeRole(r), showCloserStack: isManager || !isSetterLikeRole(r) }
}

/** One row of the Team scoreboard (from /api/dashboard/team-stats or the page's first paint). */
export interface TeamMemberStat {
  id: string
  name: string
  role: string
  doorsKnocked: number
  contacts: number
  inspectionsSet: number
  /** Scheduled appointments in period where this user is the assigned closer (credit follows reassignment). */
  inspectionsReceived?: number
  /** Inspection outcomes flagged "counts as sit" in admin; attributed like sales */
  sits: number
  sales: number
  closeRate: string
  efficiency: string
}

export type TeamScoreboardViewProps = {
  orgProfile: ClientOrgProfile
  canvassing: boolean
  isManager: boolean
  showSetterStack: boolean
  showCloserStack: boolean
  filteredSetterStats: TeamMemberStat[]
  filteredCloserStats: TeamMemberStat[]
  teamMemberCount: number
  distinctDealCounts: { sitOpportunitiesInPeriod: number; saleOpportunitiesInPeriod: number } | null
  loadingStats: boolean
  /** "this week", "Dec 1 – Dec 7", …: the period the numbers cover. */
  periodLabel: string
  /** The numbers count from what this person last saw under this screen name (none = they count only when they change while the page is open). */
  memoryPrefix?: string
  /** Lets the screen slide the rows when the ranks change (useRankSlide); no markup of its own. */
  rootRef?: Ref<HTMLDivElement>
}

/** One scoreboard number: counts (components/ui/count-to.tsx), keyed by person + column so it counts from what this viewer last saw. */
function Cell({ id, col, v, prefix }: { id: string; col: string; v: number; prefix?: string }) {
  return <CountTo value={v} memoryKey={prefix ? `${prefix}:${id}:${col}` : undefined} />
}

/** A rate the API sends as text ("33", or "—" when there is nothing to divide): counts when it is a number, else drawn as sent. */
function Pct({ id, col, text, prefix }: { id: string; col: string; text: string; prefix?: string }) {
  const n = Number(text)
  if (text === '—' || text === '' || !Number.isFinite(n)) return <>{text === '—' ? '—' : `${text}%`}</>
  return <><CountTo value={n} memoryKey={prefix ? `${prefix}:${id}:${col}` : undefined} />%</>
}

/**
 * The Team scoreboard — setter and closer stacks. ONE component: the classic dashboard (app/dashboard/DashboardClient.tsx) and the
 * role dashboards' scoreboard card (components/dashboard/TeamScoreboardCard.tsx) both draw it. Markup moved here unchanged
 * (the classic golden snapshot pins it); its numbers come from the caller (team-stats), never computed here.
 */
export default function TeamScoreboardView({
  orgProfile,
  canvassing,
  isManager,
  showSetterStack,
  showCloserStack,
  filteredSetterStats,
  filteredCloserStats,
  teamMemberCount,
  distinctDealCounts,
  loadingStats,
  periodLabel,
  memoryPrefix,
  rootRef,
}: TeamScoreboardViewProps) {
  const rw = <T extends string>(roofing: T, other: T): T => roofingOr(orgProfile, roofing, other)
  return (
    <div ref={rootRef} className="bg-white rounded-xl shadow-sm border border-gray-100 mb-6 sm:mb-8 overflow-hidden">{/* ui-ok: moved verbatim from DashboardClient; the classic golden pins this markup */}
      <div className="p-3 sm:p-4 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Team scoreboard</h2>
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="text-xs sm:text-sm text-gray-700 text-right sm:text-left">
            <span className="whitespace-nowrap">{teamMemberCount} reps</span>
            {isManager && distinctDealCounts && !loadingStats && (
              <span
                className="block sm:inline sm:ml-2 text-gray-600 text-[11px] sm:text-xs mt-0.5 sm:mt-0"
                title={rw('Setter and closer tables can both credit the same job, so unique totals are shown separately.', 'Field and sales tables can both credit the same job, so unique totals are shown separately.')}
              >
                Unique: {distinctDealCounts.sitOpportunitiesInPeriod} sits ·{' '}
                {distinctDealCounts.saleOpportunitiesInPeriod} sales
              </span>
            )}
          </div>
        </div>
      </div>

      {loadingStats ? (
        <div className="p-8 text-center text-gray-700">
          <div className="flex items-center justify-center gap-2">
            <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            Loading stats...
          </div>
        </div>
      ) : (
        <>
          {canvassing && showSetterStack && filteredSetterStats.length > 0 && (
            <div className="border-t border-gray-100">
              <h3 className="px-3 sm:px-4 pt-4 pb-2 text-sm font-semibold text-gray-800">{rw('Setter stats', 'Field rep stats')}</h3>
              <div className="block sm:hidden divide-y divide-gray-100">
                {filteredSetterStats.map((member, index) => (
                  <div
                    key={member.id}
                    data-rank-key={member.id}
                    className={`p-3 ${index === 0 ? 'bg-yellow-50' : index === 1 ? 'bg-gray-50' : index === 2 ? 'bg-orange-50/50' : ''}`}
                  >
                    <div className="flex items-center gap-3 mb-3">
                      <div className="flex items-center justify-center w-8 h-8 flex-shrink-0">
                        {index === 0 ? (
                          <span className="text-xl">🥇</span>
                        ) : index === 1 ? (
                          <span className="text-xl">🥈</span>
                        ) : index === 2 ? (
                          <span className="text-xl">🥉</span>
                        ) : (
                          <span className="text-sm font-medium text-gray-700">#{index + 1}</span>
                        )}
                      </div>
                      <div className="w-8 h-8 bg-brand-100 rounded-full flex items-center justify-center flex-shrink-0">
                        <span className="text-sm font-medium text-brand-700">
                          {member.name.charAt(0).toUpperCase()}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-gray-900 truncate">{member.name}</p>
                        <p className="text-xs text-gray-700 capitalize">{member.role.replace('_', ' ')}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 text-center">
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.doorsKnocked > 0 ? 'text-blue-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="s.doors" v={member.doorsKnocked} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Doors{' '}
                          <span className="text-gray-600">(pins · {periodLabel})</span>
                        </p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.contacts > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="s.contacts" v={member.contacts || 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Contacts{' '}
                          <span className="text-gray-600">({periodLabel})</span>
                        </p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.inspectionsSet > 0 ? 'text-amber-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="s.set" v={member.inspectionsSet} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">Insp. set</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${(member.sits ?? 0) > 0 ? 'text-cyan-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="s.sits" v={member.sits ?? 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">{sitsLabel(orgProfile)}</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.sales > 0 ? 'text-green-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="s.sales" v={member.sales} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">Sales</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Rank</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Rep</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Doors
                        <span className="block font-normal normal-case text-gray-600">
                          (pins · {periodLabel})
                        </span>
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Contacts
                        <span className="block font-normal normal-case text-gray-600">
                          ({periodLabel})
                        </span>
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">Insp. set</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">{sitsLabel(orgProfile)}</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">Sales</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredSetterStats.map((member, index) => (
                      <tr
                        key={member.id}
                        data-rank-key={member.id}
                        className={index === 0 ? 'bg-yellow-50' : index === 1 ? 'bg-gray-50' : index === 2 ? 'bg-orange-50/50' : ''}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-center w-8 h-8">
                            {index === 0 ? (
                              <span className="text-xl">🥇</span>
                            ) : index === 1 ? (
                              <span className="text-xl">🥈</span>
                            ) : index === 2 ? (
                              <span className="text-xl">🥉</span>
                            ) : (
                              <span className="text-sm font-medium text-gray-700">{index + 1}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 bg-brand-100 rounded-full flex items-center justify-center">
                              <span className="text-sm font-medium text-brand-700">
                                {member.name.charAt(0).toUpperCase()}
                              </span>
                            </div>
                            <div>
                              <p className="font-medium text-gray-900">{member.name}</p>
                              <p className="text-xs text-gray-700 capitalize">{member.role.replace('_', ' ')}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.doorsKnocked > 0 ? 'text-blue-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="s.doors" v={member.doorsKnocked} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.contacts > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="s.contacts" v={member.contacts || 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.inspectionsSet > 0 ? 'text-amber-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="s.set" v={member.inspectionsSet} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${(member.sits ?? 0) > 0 ? 'text-cyan-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="s.sits" v={member.sits ?? 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.sales > 0 ? 'text-green-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="s.sales" v={member.sales} prefix={memoryPrefix} />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {showCloserStack && filteredCloserStats.length > 0 && (
            <div className="border-t border-gray-100">
              <h3 className="px-3 sm:px-4 pt-4 pb-2 text-sm font-semibold text-gray-800">{rw('Closer stats', 'Salesperson stats')}</h3>
              <div className="block sm:hidden divide-y divide-gray-100">
                {filteredCloserStats.map((member, index) => (
                  <div
                    key={member.id}
                    data-rank-key={member.id}
                    className={`p-3 ${index === 0 ? 'bg-yellow-50' : index === 1 ? 'bg-gray-50' : index === 2 ? 'bg-orange-50/50' : ''}`}
                  >
                    <div className="flex items-center gap-3 mb-3">
                      <div className="flex items-center justify-center w-8 h-8 flex-shrink-0">
                        {index === 0 ? (
                          <span className="text-xl">🥇</span>
                        ) : index === 1 ? (
                          <span className="text-xl">🥈</span>
                        ) : index === 2 ? (
                          <span className="text-xl">🥉</span>
                        ) : (
                          <span className="text-sm font-medium text-gray-700">#{index + 1}</span>
                        )}
                      </div>
                      <div className="w-8 h-8 bg-brand-100 rounded-full flex items-center justify-center flex-shrink-0">
                        <span className="text-sm font-medium text-brand-700">
                          {member.name.charAt(0).toUpperCase()}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-gray-900 truncate">{member.name}</p>
                        <p className="text-xs text-gray-700 capitalize">{member.role.replace('_', ' ')}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 text-center">
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.doorsKnocked > 0 ? 'text-blue-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.doors" v={member.doorsKnocked} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Doors{' '}
                          <span className="text-gray-600">(pins · {periodLabel})</span>
                        </p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${(member.contacts ?? 0) > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.contacts" v={member.contacts ?? 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Contacts{' '}
                          <span className="text-gray-600">({periodLabel})</span>
                        </p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${(member.inspectionsSet ?? 0) > 0 ? 'text-orange-500' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.set" v={member.inspectionsSet ?? 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">Set</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${(member.inspectionsReceived ?? 0) > 0 ? 'text-sky-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.recv" v={member.inspectionsReceived ?? 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">Recv.</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${(member.sits ?? 0) > 0 ? 'text-cyan-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.sits" v={member.sits ?? 0} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">{sitsLabel(orgProfile)}</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.sales > 0 ? 'text-green-600' : 'text-gray-600'}`}>
                          <Cell id={member.id} col="c.sales" v={member.sales} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">Sales</p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.closeRate !== '—' && parseInt(member.closeRate) > 0 ? 'text-brand-700' : 'text-gray-600'}`}>
                          <Pct id={member.id} col="c.close" text={member.closeRate} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Close %{' '}
                          <span className="text-gray-600">({periodLabel})</span>
                        </p>
                      </div>
                      <div>
                        <p className={`text-base font-bold tabular-nums ${member.efficiency !== '—' && parseInt(member.efficiency ?? '0') > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                          <Pct id={member.id} col="c.eff" text={member.efficiency} prefix={memoryPrefix} />
                        </p>
                        <p className="text-xs text-gray-700">
                          Effic. %{' '}
                          <span className="text-gray-600">({periodLabel})</span>
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Rank</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Rep</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Doors
                        <span className="block font-normal normal-case text-gray-600">
                          (pins · {periodLabel})
                        </span>
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Contacts
                        <span className="block font-normal normal-case text-gray-600">
                          ({periodLabel})
                        </span>
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">Insp. set</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Insp. recv.
                        <span className="block font-normal normal-case text-gray-600">({rw('assigned closer', 'assigned salesperson')})</span>
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">{sitsLabel(orgProfile)}</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">Sales</th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider">
                        Close %
                        <span className="block font-normal normal-case text-gray-600">
                          ({periodLabel})
                        </span>
                      </th>
                      <th
                        className="px-4 py-3 text-center text-xs font-medium text-gray-700 uppercase tracking-wider"
                        title={rw("Sales ÷ appointments on this closer's calendar in the period (not the same as sits ÷ insp. received).", "Sales ÷ appointments on this salesperson's calendar in the period (not the same as visits done ÷ visits received).")}
                      >
                        Effic. %
                        <span className="block font-normal normal-case text-gray-600">
                          ({periodLabel})
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredCloserStats.map((member, index) => (
                      <tr
                        key={member.id}
                        data-rank-key={member.id}
                        className={index === 0 ? 'bg-yellow-50' : index === 1 ? 'bg-gray-50' : index === 2 ? 'bg-orange-50/50' : ''}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-center w-8 h-8">
                            {index === 0 ? (
                              <span className="text-xl">🥇</span>
                            ) : index === 1 ? (
                              <span className="text-xl">🥈</span>
                            ) : index === 2 ? (
                              <span className="text-xl">🥉</span>
                            ) : (
                              <span className="text-sm font-medium text-gray-700">{index + 1}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 bg-brand-100 rounded-full flex items-center justify-center">
                              <span className="text-sm font-medium text-brand-700">
                                {member.name.charAt(0).toUpperCase()}
                              </span>
                            </div>
                            <div>
                              <p className="font-medium text-gray-900">{member.name}</p>
                              <p className="text-xs text-gray-700 capitalize">{member.role.replace('_', ' ')}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.doorsKnocked > 0 ? 'text-blue-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.doors" v={member.doorsKnocked} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${(member.contacts ?? 0) > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.contacts" v={member.contacts ?? 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${(member.inspectionsSet ?? 0) > 0 ? 'text-orange-500' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.set" v={member.inspectionsSet ?? 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${(member.inspectionsReceived ?? 0) > 0 ? 'text-sky-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.recv" v={member.inspectionsReceived ?? 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${(member.sits ?? 0) > 0 ? 'text-cyan-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.sits" v={member.sits ?? 0} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.sales > 0 ? 'text-green-600' : 'text-gray-600'}`}>
                            <Cell id={member.id} col="c.sales" v={member.sales} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.closeRate !== '—' && parseInt(member.closeRate) > 0 ? 'text-brand-700' : 'text-gray-600'}`}>
                            <Pct id={member.id} col="c.close" text={member.closeRate} prefix={memoryPrefix} />
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-lg font-bold tabular-nums ${member.efficiency !== '—' && parseInt(member.efficiency ?? '0') > 0 ? 'text-purple-600' : 'text-gray-600'}`}>
                            <Pct id={member.id} col="c.eff" text={member.efficiency} prefix={memoryPrefix} />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {filteredSetterStats.length === 0 && filteredCloserStats.length === 0 && (
            <div className="p-8 text-center text-gray-700">No team member stats available</div>
          )}
        </>
      )}
    </div>
  )
}
