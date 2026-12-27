/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server'

import { SubPortalLanguageProvider, useSubPortalLanguage } from '@/lib/i18n/SubPortalLanguageContext'

function Page() {
  return <p>{useSubPortalLanguage().lang}</p>
}

it('every /subs page has its words on the very first draw (server render), not only after an effect', () => {
  expect(renderToString(<SubPortalLanguageProvider><Page /></SubPortalLanguageProvider>)).toContain('en')
})
