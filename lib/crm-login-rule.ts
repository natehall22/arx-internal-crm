/**
 * The ONE default for "does this new person get a CRM login?" (Nathan, 2026-12-22: at Precision only crew LEADS sign in; crew members
 * don't, but get pay previews by email). Used by the Users screen's Add User and the AI connector's add_team_member. Pure, client-safe.
 * A crew member (Field Tech) who is not a crew lead starts with no login; a crew lead and every other role start with one.
 */
export function defaultsToNoLogin(input: { role: string | null | undefined; crewLead: boolean }): boolean {
  return input.role === 'field_tech' && !input.crewLead
}
