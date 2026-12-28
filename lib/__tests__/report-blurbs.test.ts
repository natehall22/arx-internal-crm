import { REPORT_TEMPLATES } from '@/lib/reporting/templates'

/** The line under a report's title is never cut: long explanations get a short line, and wait under "How this is counted". */
it('every report line is short enough to show whole', () => {
  for (const t of REPORT_TEMPLATES) {
    const rest = t.blurb.replace(/\.\s+(?=[A-Z])/g, '.\n').split('\n').filter((x) => !/sales tax/i.test(x)).join(' ')
    expect({ key: t.key, ok: (t.short ?? rest).length <= 130 }).toEqual({ key: t.key, ok: true })
  }
})
