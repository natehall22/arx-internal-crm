/**
 * The company's settings as they may be sent to a browser by a route that returns them whole (canvass app data, the Settings page,
 * the pricing page). Keys that hold owner-only money decisions are removed here, once, for every such route:
 *   quoteMargin - goal margin %, overhead $ and the travel rule (lib/quote-margin.ts); read on the server by
 *                 loadBuilderQuoteMargin (people with reports:financials only) and edited only through /api/admin/quote-margin.
 *   payrollAccounting - who gets the "pay approved" email (people + outside addresses); payroll admins read/write it only through
 *                 /api/admin/payroll/pay-week/accounting/recipients.
 *   payPreview - the owner's automatic pay preview day/time and who turned it on; read/written only through
 *                 /api/admin/payroll/pay-week/previews.
 * Add a key here, never strip it route by route. Pure.
 */
export const BROWSER_HIDDEN_SETTINGS_KEYS = ['quoteMargin', 'payrollAccounting', 'payPreview'] as const

export function settingsForBrowser(settings: unknown): Record<string, unknown> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {}
  const out: Record<string, unknown> = { ...(settings as Record<string, unknown>) }
  for (const k of BROWSER_HIDDEN_SETTINGS_KEYS) delete out[k]
  return out
}
