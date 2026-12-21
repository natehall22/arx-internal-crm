/** Roofing-profile-only starter wording (shown only to companies on the roofing profile; see `forProfile` in starter-forms.ts). */
import type { FormSection } from '@/lib/signing/starter-forms'

// roofing-ok: shown only to companies on the roofing profile (forProfile in starter-forms.ts)
export const ROOFING_WARRANTY_SECTION: FormSection = {
  heading: 'Manufacturer warranty',
  // roofing-ok: roofing profile only
  body: 'If the roof system is registered with the shingle manufacturer, the manufacturer\u2019s own transfer rules apply (often a notice within a set number of days after the sale and a fee). {company} will help the new owner file the manufacturer\u2019s transfer form. Manufacturer warranty registration number: [Registration number]',
}
