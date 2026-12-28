import type { Metadata } from 'next'
import { headers } from 'next/headers'
import LegalPage from '@/components/landing/legal/LegalPage'
import { TERMS } from '@/components/landing/legal/words'
import { loadLoginCompany, productPageIcons } from '@/lib/company-login'
import { showsNewFrontPage } from '@/lib/front-page'
import { PRODUCT_NAME } from '@/lib/product'

export const dynamic = 'force-dynamic'

/** Nothing changes until the new front page is switched on, and then only on the product's own address (lib/front-page.ts). */
export async function generateMetadata(): Promise<Metadata> {
  if (!showsNewFrontPage(headers())) return {}
  return { title: `${TERMS.title}: ${PRODUCT_NAME}`, ...(await productPageIcons()) }
}

export default async function TermsOfService() {
  if (showsNewFrontPage(headers())) return <LegalPage page={TERMS} />
  // The original company's wording only on an unfenced legacy address; otherwise this address's own company.
  const login = await loadLoginCompany()
  if (login.state !== 'legacy') {
    const who = login.state === 'company' && login.name ? login.name : 'the company that gave you access'
    return (
      <main style={{ maxWidth: 800, margin: '60px auto', padding: '20px' }}>
        <h1>Terms of Service</h1>
        <p>This system is intended for authorized personnel of {who} only. Unauthorized access or use is prohibited.</p>
        <p>Use of this system implies acceptance of company policies and operational standards.</p>
      </main>
    )
  }
  return (
    <main style={{ maxWidth: 800, margin: "60px auto", padding: "20px" }}>
      <h1>ARX CRM Terms of Service</h1>

      <p>
        ARX CRM is intended for authorized ARX Roofing &amp; Exteriors personnel only.
        Unauthorized access or use is prohibited.
      </p>

      <p>
        Use of this system implies acceptance of company policies and operational standards.
      </p>
    </main>
  );
}
