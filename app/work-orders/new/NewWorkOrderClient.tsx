'use client'

import AddressAutocomplete from '@/components/AddressAutocomplete'
import { useSubWords } from '@/hooks/useSubWords'
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import SettingsShell from '@/components/admin/SettingsShell'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import Link from 'next/link'
import { toast } from '@/components/ui/toast'
import PapersWarning from '@/components/subs/PapersWarning'
import { papersWarning, type CrewPapers } from '@/lib/trade-papers'

interface Customer {
  id: string
  name: string
  address_text: string
}

interface Project {
  id: string
  address_text: string
  customer_id: string
  customers?: any
}

interface User {
  id: string
  full_name: string
  role: string
}

interface SubContractor {
  id: string
  company_name: string
  contact_name: string
  services: string[]
  papers?: CrewPapers
}

interface NewWorkOrderClientProps {
  customers: Customer[]
  projects: Project[]
  users: User[]
  subs: SubContractor[]
  /** The company's day: papers are judged on it while the work order has no date. */
  today?: string
  initialCustomerId?: string
  initialProjectId?: string
  initialJobId?: string
  initialAddress?: string
}

export default function NewWorkOrderClient({
  customers,
  projects,
  users,
  subs,
  today,
  initialCustomerId,
  initialProjectId,
  initialJobId,
  initialAddress,
}: NewWorkOrderClientProps) {
  const w = useSubWords()
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  // Armed before the first await: a double tap must not create two work orders.
  const submittingRef = useRef(false)

  // Parse initial address
  const parseAddress = (addressText: string) => {
    const parts = addressText.split(',')
    return {
      address: parts[0]?.trim() || '',
      city: parts[1]?.trim() || '',
      state: parts[2]?.trim().split(' ')[0] || '',
      zip: parts[2]?.trim().split(' ')[1] || '',
    }
  }

  // Set initial form data based on props
  const getInitialFormData = () => {
    let address = '', city = '', state = '', zip = ''
    let customer_id = initialCustomerId || ''
    let project_id = initialProjectId || ''

    if (initialProjectId) {
      const project = projects.find(p => p.id === initialProjectId)
      if (project) {
        customer_id = project.customer_id || customer_id
        const parsed = parseAddress(project.address_text || initialAddress || '')
        address = parsed.address
        city = parsed.city
        state = parsed.state
        zip = parsed.zip
      }
    } else if (initialCustomerId) {
      const customer = customers.find(c => c.id === initialCustomerId)
      if (customer?.address_text) {
        const parsed = parseAddress(customer.address_text)
        address = parsed.address
        city = parsed.city
        state = parsed.state
        zip = parsed.zip
      }
    } else if (initialAddress) {
      const parsed = parseAddress(initialAddress)
      address = parsed.address
      city = parsed.city
      state = parsed.state
      zip = parsed.zip
    }

    return {
      work_order_type: 'go_back',
      priority: 'normal',
      title: '',
      description: '',
      scope_of_work: '',
      customer_id,
      project_id,
      job_id: initialJobId || '',
      assignee_type: 'none',
      assigned_user_id: '',
      assigned_sub_id: '',
      address,
      city,
      state,
      zip,
      scheduled_date: '',
      estimated_hours: '',
      materials: [] as { name: string; quantity: string; unit: string }[],
    }
  }

  const [formData, setFormData] = useState(getInitialFormData)
  const crew = formData.assignee_type === 'sub' ? subs.find((s) => s.id === formData.assigned_sub_id) : undefined
  const workDay = formData.scheduled_date || today
  const papersOut = crew && workDay ? papersWarning(crew.company_name, crew.papers, workDay) : null

  const handleCustomerChange = (customerId: string) => {
    setFormData(prev => ({ ...prev, customer_id: customerId, project_id: '' }))
    
    const customer = customers.find(c => c.id === customerId)
    if (customer?.address_text) {
      const parsed = parseAddress(customer.address_text)
      setFormData(prev => ({
        ...prev,
        customer_id: customerId,
        ...parsed,
      }))
    }
  }

  const handleProjectChange = (projectId: string) => {
    const project = projects.find(p => p.id === projectId)
    if (project) {
      setFormData(prev => ({
        ...prev,
        project_id: projectId,
        customer_id: project.customer_id || prev.customer_id,
      }))
      
      if (project.address_text) {
        const parsed = parseAddress(project.address_text)
        setFormData(prev => ({
          ...prev,
          ...parsed,
        }))
      }
    }
  }

  const addMaterial = () => {
    setFormData(prev => ({
      ...prev,
      materials: [...prev.materials, { name: '', quantity: '', unit: 'each' }],
    }))
  }

  const updateMaterial = (index: number, field: string, value: string) => {
    setFormData(prev => ({
      ...prev,
      materials: prev.materials.map((m, i) => 
        i === index ? { ...m, [field]: value } : m
      ),
    }))
  }

  const removeMaterial = (index: number) => {
    setFormData(prev => ({
      ...prev,
      materials: prev.materials.filter((_, i) => i !== index),
    }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    
    if (!formData.title) {
      toast.error('Please enter a title')
      return
    }

    if (submittingRef.current) return
    submittingRef.current = true
    setSaving(true)
    let created = false

    try {
      // One server route writes it (POST /api/work-orders: job-board gate, every id checked against this company).
      const res = await fetch('/api/work-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      })
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string }
      if (!res.ok || !body.id) {
        toast.error(body.error || 'Failed to create work order')
        return
      }
      // Stays armed while the page moves on: a late second tap must not create another.
      created = true
      router.replace(`/work-orders/${body.id}`)
    } catch (error) {
      console.error('Error creating work order:', error)
      toast.error('Failed to create work order. Check your connection and try again.')
    } finally {
      if (!created) {
        submittingRef.current = false
        setSaving(false)
      }
    }
  }

  return (
    <SettingsShell title="New Work Order" subtitle="Create a return visit, repair or service work order" width="form" back={{ href: '/work-orders', label: 'Work Orders' }}>
        <Card>
          <form onSubmit={handleSubmit} className="p-6 space-y-6 max-sm:[&_input:not([type=radio]):not([type=checkbox])]:min-h-tap max-sm:[&_input]:text-base max-sm:[&_select]:min-h-tap max-sm:[&_select]:text-base">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="mb-2 block text-ui-sm font-semibold text-ink">Type *</label>
                <select
                  value={formData.work_order_type}
                  onChange={(e) => setFormData(prev => ({ ...prev, work_order_type: e.target.value }))}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                >
                  <option value="go_back">Return visit</option>
                  <option value="repair">Repair</option>
                  <option value="warranty">Warranty</option>
                  <option value="punch_list">Punch List</option>
                  <option value="inspection">Inspection</option>
                  {/* No "Install": installs are a job's crews, scheduled on the job page
                      (Schedule & Crews) where the sub's invite and photo link are sent. */}
                  <option value="service_call">Service Call</option>
                </select>
              </div>
              <div>
                <label className="mb-2 block text-ui-sm font-semibold text-ink">Priority</label>
                <select
                  value={formData.priority}
                  onChange={(e) => setFormData(prev => ({ ...prev, priority: e.target.value }))}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                >
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-2 block text-ui-sm font-semibold text-ink">Title *</label>
              <input
                type="text"
                value={formData.title}
                onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                placeholder="Brief description of the work needed"
                required
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="mb-2 block text-ui-sm font-semibold text-ink">Customer</label>
                <select
                  value={formData.customer_id}
                  onChange={(e) => handleCustomerChange(e.target.value)}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                >
                  <option value="">Select customer...</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-2 block text-ui-sm font-semibold text-ink">Related Project</label>
                <select
                  value={formData.project_id}
                  onChange={(e) => handleProjectChange(e.target.value)}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                >
                  <option value="">Select project...</option>
                  {projects
                    .filter(p => !formData.customer_id || p.customer_id === formData.customer_id)
                    .map(p => (
                      <option key={p.id} value={p.id}>
                        {p.customers?.name ? `${p.customers.name} - ` : ''}{p.address_text}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="col-span-2">
                <label className="mb-2 block text-ui-sm font-semibold text-ink">Address</label>
                <AddressAutocomplete
                  value={formData.address}
                  onChange={(v) => setFormData(prev => ({ ...prev, address: v }))}
                  onPick={(p) => setFormData(prev => ({ ...prev, address: [p.line, p.unit].filter(Boolean).join(' '), city: p.city || prev.city, state: p.state || prev.state, zip: p.zip || prev.zip }))}
                  autoComplete="address-line1"
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  placeholder="Street address"
                />
              </div>
              <div>
                <label className="mb-2 block text-ui-sm font-semibold text-ink">City</label>
                <input
                  type="text"
                  value={formData.city}
                  onChange={(e) => setFormData(prev => ({ ...prev, city: e.target.value }))}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">State</label>
                  <input
                    type="text"
                    value={formData.state}
                    onChange={(e) => setFormData(prev => ({ ...prev, state: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  />
                </div>
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">Zip</label>
                  <input
                    type="text"
                    value={formData.zip}
                    onChange={(e) => setFormData(prev => ({ ...prev, zip: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  />
                </div>
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="look-card-title mb-4 text-xl font-semibold text-ink">Assignment</h3>
              <div className="space-y-4">
                <div className="flex gap-4 max-sm:flex-wrap max-sm:gap-y-0 max-sm:[&>label]:min-h-tap">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="assignee_type"
                      value="none"
                      checked={formData.assignee_type === 'none'}
                      onChange={(e) => setFormData(prev => ({ ...prev, assignee_type: e.target.value }))}
                    />
                    <span className="text-sm text-ink">Unassigned</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="assignee_type"
                      value="user"
                      checked={formData.assignee_type === 'user'}
                      onChange={(e) => setFormData(prev => ({ ...prev, assignee_type: e.target.value }))}
                    />
                    <span className="text-sm text-ink">In-House Employee</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="assignee_type"
                      value="sub"
                      checked={formData.assignee_type === 'sub'}
                      onChange={(e) => setFormData(prev => ({ ...prev, assignee_type: e.target.value }))}
                    />
                    <span className="text-sm text-ink">{w('Sub-Contractor', 'one')}</span>
                  </label>
                </div>

                {formData.assignee_type === 'user' && (
                  <select
                    value={formData.assigned_user_id}
                    onChange={(e) => setFormData(prev => ({ ...prev, assigned_user_id: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  >
                    <option value="">Select employee...</option>
                    {users.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.full_name} ({u.role})
                      </option>
                    ))}
                  </select>
                )}

                {formData.assignee_type === 'sub' && (
                  <select
                    value={formData.assigned_sub_id}
                    onChange={(e) => setFormData(prev => ({ ...prev, assigned_sub_id: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  >
                    <option value="">Select sub-contractor...</option>
                    {subs.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.company_name} {s.contact_name ? `(${s.contact_name})` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <PapersWarning note={papersOut?.text ?? null} className="mt-2" />
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="look-card-title mb-4 text-xl font-semibold text-ink">Details</h3>
              <div className="space-y-4">
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">What&apos;s wrong?</label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    rows={3}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                    placeholder="Detailed description of the issue or work needed..."
                  />
                </div>
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">Work to do</label>
                  <textarea
                    value={formData.scope_of_work}
                    onChange={(e) => setFormData(prev => ({ ...prev, scope_of_work: e.target.value }))}
                    rows={3}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                    placeholder="Specific tasks to be completed..."
                  />
                </div>
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="look-card-title mb-4 text-xl font-semibold text-ink">Scheduling</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">Scheduled Date</label>
                  <input
                    type="date"
                    value={formData.scheduled_date}
                    onChange={(e) => setFormData(prev => ({ ...prev, scheduled_date: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  />
                </div>
                <div>
                  <label className="mb-2 block text-ui-sm font-semibold text-ink">Estimated Hours</label>
                  <input
                    type="number"
                    step="0.5"
                    value={formData.estimated_hours}
                    onChange={(e) => setFormData(prev => ({ ...prev, estimated_hours: e.target.value }))}
                    className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                    placeholder="e.g., 2.5"
                  />
                </div>
              </div>
            </div>

            <div className="border-t pt-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="look-card-title text-xl font-semibold text-ink">Materials Needed</h3>
                <button
                  type="button"
                  onClick={addMaterial}
                  className="min-h-tap text-ui-sm font-semibold text-brand-800 underline"
                >
                  + Add Material
                </button>
              </div>
              {formData.materials.length === 0 ? (
                <p className="text-sm text-ink">No materials added</p>
              ) : (
                <div className="space-y-2">
                  {formData.materials.map((material, index) => (
                    <div key={index} className="flex gap-2 items-center">
                      <input
                        type="text"
                        value={material.name}
                        onChange={(e) => updateMaterial(index, 'name', e.target.value)}
                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        placeholder="Material name"
                      />
                      <input
                        type="number"
                        value={material.quantity}
                        onChange={(e) => updateMaterial(index, 'quantity', e.target.value)}
                        className="w-24 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        placeholder="Qty"
                      />
                      <select
                        value={material.unit}
                        onChange={(e) => updateMaterial(index, 'unit', e.target.value)}
                        className="w-28 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                      >
                        <option value="each">Each</option>
                        <option value="sqft">Sq Ft</option>
                        <option value="lf">Linear Ft</option>
                        <option value="bundle">Bundle</option>
                        <option value="box">Box</option>
                        <option value="roll">Roll</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => removeMaterial(index)}
                        aria-label="Remove material"
                        className="inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center text-red-700"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t pt-6 flex justify-end gap-4">
              <Link href="/work-orders" className={buttonVariants({ variant: 'secondary' })}>
                Cancel
              </Link>
              <Button type="submit" loading={saving}>
                {saving ? 'Creating...' : 'Create Work Order'}
              </Button>
            </div>
          </form>
        </Card>
    </SettingsShell>
  )
}
