export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'
import { categoryScopeOf } from '@/lib/category-scope'
import { closerCustomerIds, ownScopeOfProfile, ownerOfLinks } from '@/lib/closer-scope'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth } from '@/lib/auth'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { withCrewPapers } from '@/lib/trade-papers-db'
import { createClient } from '@/lib/supabase/server'
import NewWorkOrderClient from './NewWorkOrderClient'

interface PageProps {
  searchParams?: {
    customer?: string
    customer_id?: string
    project?: string
    project_id?: string
    job_id?: string
    address?: string
  }
}

export default async function NewWorkOrderPage({ searchParams }: PageProps) {
  const { profile } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  const supabase = createClient()

  const [customersRes, projectsRes, usersRes, subsRes] = await Promise.all([
    supabase
      .from('customers')
      .select('id, name, address_text')
      .eq('org_id', profile.org_id)
      .order('name'),
    supabase
      .from('projects')
      .select('id, address_text, customer_id, customers(name)')
      .eq('org_id', profile.org_id)
      .order('created_at', { ascending: false }),
    supabase
      .from('users')
      .select('id, full_name, role')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .in('role', ['operations', 'admin', 'regional_manager', 'sales_manager'])
      .order('full_name'),
    supabase
      .from('sub_contractors')
      .select('id, company_name, contact_name, services')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('company_name'),
  ])

  // A closer picks only from their own customers and projects (the save checks the same rule). Everyone else: the lists as they are.
  let customers = customersRes.data || []
  let projects = projectsRes.data || []
  const own = ownScopeOfProfile(profile)
  if (own.scoped) {
    const admin = createServiceClient()
    const [mine, owners] = await Promise.all([closerCustomerIds(admin, own), ownerOfLinks(admin, own, projects.map((p) => ({ kind: 'project' as const, id: p.id }))).catch(() => new Map<string, string>())])
    customers = customers.filter((c) => mine?.has(c.id))
    projects = projects.filter((p) => owners.get(`project:${p.id}`) === 'own')
  }

  // Paper dates, for the “out of date” warning under the crew picker (switch `tradePapers`).
  const service = createServiceClient()
  const [subs, today] = await Promise.all([withCrewPapers(service, profile.org_id, subsRes.data || []), orgTodayYmd(service, profile.org_id)])

  const initialCustomerId = searchParams?.customer || searchParams?.customer_id || undefined
  const initialProjectId = searchParams?.project || searchParams?.project_id || undefined
  const initialJobId = searchParams?.job_id || undefined
  const initialAddress = searchParams?.address || undefined

  return (
    <NewWorkOrderClient
      customers={customers}
      projects={projects}
      users={usersRes.data || []}
      subs={subs}
      today={today}
      initialCustomerId={initialCustomerId}
      initialProjectId={initialProjectId}
      initialJobId={initialJobId}
      initialAddress={initialAddress}
    />
  )
}
