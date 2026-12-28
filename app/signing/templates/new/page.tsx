export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import BackLink from '@/components/BackLink'
import Nav from '@/components/Nav'
import SendDocumentFlow from '@/components/signing/SendDocumentFlow'
import { StarterFormEditor, StarterFormList } from '@/components/signing/StarterForms'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { getDocumentBrand } from '@/lib/org-brand'
import { loadOrgProfile } from '@/lib/org-profile'
import { canManageTemplates } from '@/lib/signing/access'
import { filledStarter, findStarter, initialSenderBlanks, missingBrand, missingBrandMessage, starterSummaries } from '@/lib/signing/starter-forms'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Save a document and where its fields go, once; anyone who can send then sends it in three taps. Managers and admins.
 * `?starter=<id>` opens a starter form's wording (filled with this company's own brand) to edit before saving.
 */
export default async function NewTemplatePage({ searchParams }: { searchParams?: { starter?: string } }) {
  const { authUser, profile } = await requireAuth({ next: '/signing/templates/new' })
  const admin = createServiceClient()
  if (!(await canManageTemplates(admin, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id }))) redirect('/signing')
  const starter = searchParams?.starter ? findStarter(searchParams.starter, (await loadOrgProfile(admin, profile.org_id)).id) : null
  if (starter) {
    const d = await getDocumentBrand(admin, profile.org_id)
    const brand = { name: d.legalName || d.name, addressLine: d.addressLine, phone: d.phone }
    const missing = missingBrand(starter, brand)
    const filled = filledStarter(starter, brand)
    const words = filled.sections.map((x) => x.body).join('\n')
    return (
      <>
        <Nav />
        <main className="px-3 py-4">
          <BackLink href="/signing/templates/new" label="New saved form" />
          <PageHeader title={`New saved form: ${starter.title}`} />
          {missing.length > 0 ? (
            <Card className="mx-auto max-w-2xl p-4 text-base text-ink" role="alert">
              <p className="font-semibold">{missingBrandMessage(missing)}</p>
              <p className="mt-2"><a className="font-semibold underline" href="/admin/settings">Open Company settings</a></p>
            </Card>
          ) : (
            <StarterFormEditor starterId={starter.id} title={filled.title} sections={filled.sections} signers={filled.signers} locked={starter.notice === true} senderBlanks={initialSenderBlanks(words, filled.signers, starter.sender)} />
          )}
        </main>
      </>
    )
  }
  return (
    <>
      <Nav />
      <main className="px-3 py-4">
        <BackLink href="/signing" label="Forms" />
        <PageHeader title="New saved form" />
        <div className="mx-auto mb-4 max-w-2xl"><StarterFormList starters={starterSummaries()} /></div>
        <SendDocumentFlow mode="template" />
      </main>
    </>
  )
}
