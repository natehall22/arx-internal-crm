/** Which /ops/schedule view opens: Visits for a company with service plans (unless asked for Day/Board/Calendar), else Board. `day` = Dispatch (by crew). */
export type ScheduleView = 'visits' | 'board' | 'calendar' | 'all' | 'day'

export function scheduleViewFor(visitsOn: boolean, requested: string | undefined | null): ScheduleView {
  if (requested === 'calendar') return 'calendar'
  if (requested === 'day') return 'day'
  // The owner's big picture: only for a company with service plans (others keep Board / Calendar as they are).
  if (requested === 'all' && visitsOn) return 'all'
  if (visitsOn && requested !== 'board') return 'visits'
  return 'board'
}
