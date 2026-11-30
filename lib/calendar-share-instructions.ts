/**
 * The plain steps a crew follows to share their calendar (free/busy only) with the company's install-scheduling
 * account. Pure and client-safe. The address and the provider both come from that ONE account (`orgs.install_scheduling_user_id`),
 * so the steps always match the calendar the server reads. With no usable address there are NO steps at all: crews are never
 * handed a placeholder.
 */
export type ShareProvider = 'google' | 'microsoft'

export type ShareInstructions =
  | { ready: true; text: string }
  | { ready: false; reason: 'no_account' | 'no_address'; message: string }

const KIND: Record<ShareProvider, string> = { google: 'Google', microsoft: 'Outlook' }

export function buildCalendarShareInstructions(
  shareEmail: string | null,
  company: string,
  provider: ShareProvider | null
): ShareInstructions {
  const address = (shareEmail ?? '').trim()
  if (!provider) {
    return { ready: false, reason: 'no_account', message: 'Pick who crews share with first (the box at the top of this page).' }
  }
  if (!address) {
    return {
      ready: false,
      reason: 'no_address',
      message: 'That account has no calendar address on file. Connect its calendar again, then come back.',
    }
  }
  const intro = `Share your calendar with ${company} (optional)

This lets us see when your crew is already busy so we don't double-book you. ${company} will only ever see that a time is "busy" — never the appointment details, never what the job is.

Use the same kind of calendar as ${company}: ${KIND[provider]}.`
  const outro = `That's it. ${company} will only see when you're busy, never any details about the appointment. This is optional — it just helps us schedule installs more accurately around your other jobs.`
  if (provider === 'microsoft') {
    return {
      ready: true,
      text: `${intro}

1. On a computer, open Outlook on the web (outlook.office.com/calendar).
2. At the top, click "Share", then choose your calendar.
3. Enter this address: ${address}
4. Set the permission to "Can view when I'm busy".
5. Click "Share".

${outro}`,
    }
  }
  return {
    ready: true,
    text: `${intro}

1. On a computer, open Google Calendar (calendar.google.com).
2. Click the gear icon in the top right, then "Settings".
3. On the left, under "Settings for my calendars", click your calendar's name.
4. Click "Share with specific people or groups".
5. Click "Add people and groups" and enter this address: ${address}
6. Under permissions, choose "See only free/busy (hide details)".
7. Click "Send".

${outro}`,
  }
}
