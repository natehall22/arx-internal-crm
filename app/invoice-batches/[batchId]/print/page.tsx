import { redirect } from 'next/navigation'

import PrintButton from '@/app/invoices/[invoiceId]/print/PrintButton'
import BackLink from '@/components/BackLink'
import InvoicePaper from '@/components/invoices/InvoicePaper'
import { requireAuth } from '@/lib/auth'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { findBatch, loadBatchDocument } from '@/lib/invoice-batch-db'
import { batchPaper } from '@/lib/invoice-paper'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { loadCompanyFace } from '@/lib/portal/brand'
import { createServiceClient } from '@/lib/supabase/service'
import { ymdInZone } from '@/lib/timezone'

/** The master invoice as one printable page: a block per house (job, lot / address, PO, amount) and one total. Same gate as the invoice print. */
export default async function PrintBatchPage({ params }: { params: { batchId: string } }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'masterInvoices')
  const admin = createServiceClient()
  if (!(await callerCanAccessJobBilling(admin, profile))) redirect('/dashboard')
  // Same as its routes: spans customers, so never for a person limited to some work categories or a closer (own records only).
  if (!seesEveryRecord(recordScopeOf(profile))) return <div className="p-8 text-center">Invoice not found</div>
  const batch = await findBatch(admin, profile.org_id, params.batchId)
  const doc = batch ? await loadBatchDocument(admin, profile.org_id, batch) : null
  if (!doc) return <div className="p-8 text-center">Invoice not found</div>
  const [face, zone] = await Promise.all([loadCompanyFace(admin, profile.org_id), loadOrgTimeZone(admin, profile.org_id)])
  return (
    <InvoicePaper
      view={batchPaper(doc, ymdInZone(new Date(doc.batch.sentAt ?? doc.batch.createdAt), zone))}
      logoHref={face.logoHref}
      color={face.paperColor}
      tools={<><BackLink href="/billing" label="Money" className="mb-0" /><PrintButton invoiceNumber={doc.batch.number} /></>}
    />
  )
}
