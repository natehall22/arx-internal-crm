'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import PriceBookTabs from '@/components/admin/PriceBookTabs'
import ItemPricingRules, { emptyRules, rulesFromItem, rulesPayload, type RulesForm } from '@/components/admin/ItemPricingRules'
import { getManagerSpoRoleSummary } from '@/lib/manager-commission-roles'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { defaultShowToCustomer, roofingOr, t } from '@/lib/org-profile'
import { proposalTemplateHints } from '@/lib/industry-profiles-proposal'
import { readPriceOptions, unitLabelForDisplay, type PriceOption } from '@/lib/price-list'
import { canEditPriceLists, canEditProposalSettings, PRICE_LIST_NAME_MAX } from '@/lib/price-list-access'
import { COMPUTED_ORDER_LINES } from '@/lib/materials-order-lines'

interface PricebookItem {
  id: string
  name: string
  category: string
  unit: string
  unit_price: number
  visibility: string
  is_adder: boolean
  adder_category: string | null
  price_type: 'fixed' | 'percentage' | null
  is_commissionable: boolean
  commission_percent: number | null  // What % of the adder is commissionable (0-100)
  commission_cap: number | null      // Max commissionable amount per instance
  manager_spo_enabled?: boolean
  manager_spo_percent?: number | null
  active: boolean
  pricebook_id?: string | null
  price_options?: PriceOption[] | null
  description?: string | null
}

interface ProposalTemplate {
  id: string
  name: string
  description: string
  is_default: boolean
  accent_color: string
  active: boolean
}

type Tab = 'pricing' | 'adders' | 'templates'

const visibilityOptions = [
  { value: 'admin_only', label: 'Admin Only', description: 'Only admins can see pricing' },
  { value: 'managers', label: 'Managers', description: 'Admins and managers' },
  { value: 'sales_reps', label: 'Sales Reps', description: 'All sales roles' },
  { value: 'all', label: 'Everyone', description: 'All users' },
]

/** A blank add-on form (new item, after save, cancel) — one definition instead of four copies. */
function emptyAdderForm(showToCustomer = false) {
  return {
    name: '',
    category: 'addons' as 'roofing' | 'siding' | 'windows' | 'addons',
    unit: 'each',
    unit_price: '',
    adder_category: 'Other',
    price_type: 'fixed' as 'fixed' | 'percentage',
    // Cost & Profit fields
    material_cost: '',
    labor_cost: '',
    profit_margin_percent: '',
    // Commission fields
    is_commissionable: true,  // Default to yes - flows through regular commission
    commission_percent: '',   // Empty = flows through regular commission from comp plans
    commission_cap: '',       // No cap by default
    manager_spo_enabled: false,
    manager_spo_percent: '',
    // Customer visibility
    show_to_customer: showToCustomer,  // Roofing (false): adders hidden from the customer proposal by default; other companies pass true: every line is listed
    // Sales tax default for lines added from this item (lib/sales-tax.ts)
    is_taxable: true,
    // "Labor": a pricing or labor charge, kept off crew sheets (price book is_labor)
    is_labor: false,
    // "Usually ordered from": a supplier, or installer / customer / our stock ('' = not set: the job decides; migration 202612090010)
    default_vendor_id: '',
    default_material_source: '',
    // "Replaces this order line": a computed roof line a sold line from this item replaces ('' = none; lib/materials-order-lines.ts)
    replaces_order_line: '',
    // "Needs ordering": a job that sells this item needs a materials order (companies that are not roofing; migration 202612010090)
    needs_ordering: false,
    // Size options (e.g. Small lot $45): typed rows; empty = the one price above
    price_options: [] as Array<{ key?: string; label: string; price: string }>,
    // Conditions in plain words, shown on the quote line
    description: '',
  }
}

export default function AdminProposalsPage() {
  const router = useRouter()
  /** Roof squares pricing switched off (Settings → Features): no roof-square add-on units. */
  const squaresOn = useOrgFeatures().squaresPricing
  /** Add-on categories and units come from the company's industry profile (lib/industry-profiles.ts; roofing = the old lists). */
  const orgProfile = useOrgProfile()
  const pricebookProfile = orgProfile.pricebook
  /** The company's words for a price-book add-on and the page heading (roofing: Adder / Adders / Proposal Settings, as before). */
  const addOn = t(orgProfile, 'addOn')
  const addOns = t(orgProfile, 'addOns')
  /** Roofing keeps the Adder idea (flag column, "Adders are add-on items"); every other company has plain items. */
  const isRoofing = roofingOr(orgProfile, true, false)
  const addOnLc = addOn.toLowerCase()
  const addOnsLc = addOns.toLowerCase()
  const templateHints = proposalTemplateHints(orgProfile.id)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<Tab>('pricing')
  const [pricebookItems, setPricebookItems] = useState<PricebookItem[]>([])
  const [templates, setTemplates] = useState<ProposalTemplate[]>([])
  /** Price lists (e.g. Standard, Builder). Items belong to one; the page shows the chosen list's items. */
  const [priceLists, setPriceLists] = useState<Array<{ id: string; name: string; is_default: boolean; retired_at?: string | null }>>([])
  const [listId, setListId] = useState<string | null>(null)
  const [newListName, setNewListName] = useState<string | null>(null)
  const [myRole, setMyRole] = useState<string>('')
  /** Same role rule as the API's POST / PATCH / DELETE (operations may look, not change). */
  const canWrite = canEditProposalSettings(myRole)
  const [saving, setSaving] = useState(false)
  
  // Modal states
  const [showAddAdder, setShowAddAdder] = useState(false)
  const [showAddTemplate, setShowAddTemplate] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<ProposalTemplate | null>(null)
  const [editingAdder, setEditingAdder] = useState<PricebookItem | null>(null)
  
  // Form states
  const [adderForm, setAdderForm] = useState(emptyAdderForm(defaultShowToCustomer(orgProfile)))
  /** Pricing rules (migration 202612030010): quantity breaks, small order charge, coverage, crew hours, kit. Their own state so they never ride along in the form spread. */
  const [rulesForm, setRulesForm] = useState<RulesForm>(emptyRules())
  const [rulesInitial, setRulesInitial] = useState(JSON.stringify(emptyRules()))
  const [pricingRulesReady, setPricingRulesReady] = useState(false)
  const [canSeeCosts, setCanSeeCosts] = useState(false)
  const [supplierOptions, setSupplierOptions] = useState<Array<{ id: string; name: string }>>([])
  const [addOnReplaces, setAddOnReplaces] = useState<Record<string, string>>({})
  
  const [templateForm, setTemplateForm] = useState({
    name: '',
    description: '',
    accent_color: '#4f46e5',
    default_scope_of_work: '',
    default_warranty_info: '',
    default_terms_conditions: '',
    is_default: false,
  })

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      const response = await fetch('/api/admin/proposals')
      
      if (response.status === 401) {
        router.push('/login')
        return
      }
      
      if (response.status === 403) {
        router.push('/dashboard')
        return
      }
      
      if (!response.ok) {
        console.error('Failed to load proposals data')
        setLoading(false)
        return
      }
      
      const data = await response.json()
      setPricebookItems(data.pricebookItems || [])
      setPricingRulesReady(data.pricingRulesReady === true)
      setCanSeeCosts(data.canSeeCosts === true)
      setSupplierOptions(Array.isArray(data.suppliers) ? data.suppliers : [])
      setAddOnReplaces(data.addOnReplaces && typeof data.addOnReplaces === 'object' ? data.addOnReplaces : {})
      setTemplates(data.templates || [])
      setMyRole(data.role || '')
      const lists: Array<{ id: string; name: string; is_default: boolean; retired_at?: string | null }> = data.priceLists || []
      setPriceLists(lists)
      setListId((cur) => (cur && lists.some((l) => l.id === cur) ? cur : (lists.find((l) => l.is_default) ?? lists[0])?.id ?? null))
      setLoading(false)
    } catch (err) {
      console.error('Error loading data:', err)
      setLoading(false)
    }
  }

  const updateItemVisibility = async (itemId: string, visibility: string) => {
    setSaving(true)
    try {
      const response = await fetch('/api/admin/proposals', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'visibility', id: itemId, data: { visibility } }),
      })
      
      if (response.ok) {
        setPricebookItems(prev => prev.map(item => 
          item.id === itemId ? { ...item, visibility } : item
        ))
      }
    } catch (err) {
      console.error('Error updating visibility:', err)
    }
    setSaving(false)
  }

  const toggleAdder = async (itemId: string, isAdder: boolean) => {
    setSaving(true)
    try {
      const response = await fetch('/api/admin/proposals', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'toggle_adder', id: itemId, data: { is_adder: isAdder } }),
      })
      
      if (response.ok) {
        setPricebookItems(prev => prev.map(item => 
          item.id === itemId ? { ...item, is_adder: isAdder } : item
        ))
      }
    } catch (err) {
      console.error('Error toggling adder:', err)
    }
    setSaving(false)
  }

  /** The rules box: not for roofing, and only once the database has the columns. */
  const showRules = pricingRulesReady && !isRoofing

  const openRules = (item: PricebookItem | null) => {
    const r = item ? rulesFromItem(item as unknown as Record<string, unknown>) : emptyRules()
    setRulesForm(r)
    setRulesInitial(JSON.stringify(r))
  }

  const saveAdder = async () => {
    // Calculate unit_price from costs + profit margin if costs are provided
    const materialCost = parseFloat(adderForm.material_cost) || 0
    const laborCost = parseFloat(adderForm.labor_cost) || 0
    const profitMargin = parseFloat(adderForm.profit_margin_percent) || 0
    const totalCost = materialCost + laborCost
    
    // If costs and profit margin are set, calculate the selling price
    let finalUnitPrice = parseFloat(adderForm.unit_price) || 0
    if (totalCost > 0 && !adderForm.unit_price) {
      // Calculate with profit margin if provided, otherwise just use cost
      finalUnitPrice = profitMargin > 0 ? totalCost * (1 + profitMargin / 100) : totalCost
    }

    console.log('Validation check:', { name: adderForm.name, finalUnitPrice, materialCost, laborCost, profitMargin, totalCost, unit_price: adderForm.unit_price })

    if (!adderForm.name) {
      toast.error(`Please enter a name for the ${addOnLc}`)
      return
    }

    if (adderForm.manager_spo_enabled) {
      const m = parseFloat(adderForm.manager_spo_percent)
      if (!Number.isFinite(m) || m <= 0 || m > 100) {
        toast.error('Enter a Manager SPO % between 0 and 100 when Manager SPO is enabled.')
        return
      }
    }
    
    const optionRows = adderForm.price_options.filter((o) => o.label.trim() || o.price.trim())
    if (optionRows.length === 0 && finalUnitPrice <= 0) {
      toast.error('Please enter a price directly, or set material/labor costs')
      return
    }

    setSaving(true)
    console.log('Saving adder with finalUnitPrice:', finalUnitPrice, 'editing:', editingAdder?.id)
    try {
      const { needs_ordering: needsOrdering, default_vendor_id: defaultVendorId, default_material_source: defaultSource, replaces_order_line: replacesLine, ...adderFields } = adderForm
      const dataToSave = {
        ...adderFields,
        // Only a company that is not roofing has the flag (roofing keeps its materials step on every job): nothing is sent for it.
        ...(orgProfile.id !== 'roofing' ? { needs_ordering: needsOrdering } : {}),
        // Sold add-ons become supplier order lines only on the roofing materials order: only roofing sends a supplier.
        ...(orgProfile.id === 'roofing' ? { default_vendor_id: defaultVendorId || null, default_material_source: defaultVendorId ? null : defaultSource || null } : {}),
        // A Labor item never replaces an order line (the server clears it too).
        ...(orgProfile.id === 'roofing' ? { replaces_order_line: adderForm.is_labor ? '' : replacesLine } : {}),
        unit_price: finalUnitPrice.toString(),
        price_options: optionRows.map((o) => ({ ...(o.key ? { key: o.key } : {}), label: o.label.trim(), price: o.price })),
        pricebook_id: listId,
        id: editingAdder?.id, // Include ID if editing
        // Only when the person changed a rule (a plain edit never names the new columns).
        ...(showRules && adderForm.price_type !== 'percentage' && (JSON.stringify(rulesForm) !== rulesInitial || (optionRows.length > 0 && JSON.parse(rulesInitial).breaks.length > 0)) ? { pricing_rules: rulesPayload(rulesForm, canSeeCosts, optionRows.length > 0) } : {}),
      }
      console.log('Data to save:', dataToSave)

      const response = await fetch('/api/admin/proposals', {
        method: editingAdder ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'adder', data: dataToSave }),
      })
      
      console.log('Response status:', response.status)
      const result = await response.json()
      console.log('Response result:', result)
      
      if (response.ok) {
        if (result.warning) toast.error(result.warning)
        console.log('Success! Closing modal and reloading data...')
        setShowAddAdder(false)
        setEditingAdder(null)
        setAdderForm(emptyAdderForm(defaultShowToCustomer(orgProfile)))
        await loadData()
        console.log('Data reloaded')
      } else {
        console.error('API error:', result)
        // A service unit the database doesn't have yet gets its own plain message (lib/industry-profiles.ts).
        toast.error(result.code === 'unit_not_ready' ? result.error : `Failed to save ${addOnLc}: ${result.error || 'Unknown error'}`)
      }
    } catch (err) {
      console.error('Error saving adder:', err)
      toast.error(`Failed to save ${addOnLc}. Please try again.`)
    }
    setSaving(false)
  }

  const saveTemplate = async () => {
    setSaving(true)
    try {
      const response = await fetch('/api/admin/proposals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          type: 'template', 
          data: {
            ...templateForm,
            id: editingTemplate?.id,
          }
        }),
      })
      
      if (response.ok) {
        setShowAddTemplate(false)
        setEditingTemplate(null)
        setTemplateForm({
          name: '',
          description: '',
          accent_color: '#4f46e5',
          default_scope_of_work: '',
          default_warranty_info: '',
          default_terms_conditions: '',
          is_default: false,
        })
        await loadData()
      }
    } catch (err) {
      console.error('Error saving template:', err)
    }
    setSaving(false)
  }

  const deleteAdder = async (id: string) => {
    if (!(await confirmDialog({ title: `Delete this ${addOnLc}?`, destructive: true }))) return
    
    try {
      const response = await fetch(`/api/admin/proposals?type=adder&id=${id}`, {
        method: 'DELETE',
      })
      
      if (response.ok) {
        setPricebookItems(prev => prev.filter(item => item.id !== id))
      }
    } catch (err) {
      console.error('Error deleting adder:', err)
    }
  }

  const openEditAdder = (adder: PricebookItem) => {
    setEditingAdder(adder)
    
    // Determine commission mode
    let commissionMode = 'regular'
    if (!adder.is_commissionable) {
      commissionMode = 'none'
    } else if (adder.commission_percent !== null || adder.commission_cap !== null) {
      commissionMode = 'custom'
    }
    
    setAdderForm({
      name: adder.name,
      category: (adder.category as 'roofing' | 'siding' | 'windows' | 'addons') || 'addons',
      unit: adder.unit || 'each',
      unit_price: adder.unit_price?.toString() || '',
      adder_category: adder.adder_category || 'Other',
      price_type: adder.price_type || 'fixed',
      material_cost: (adder as any).material_cost?.toString() || '',
      labor_cost: (adder as any).labor_cost?.toString() || '',
      profit_margin_percent: (adder as any).profit_margin_percent?.toString() || '',
      is_commissionable: adder.is_commissionable ?? true,
      commission_percent: adder.commission_percent?.toString() || '',
      commission_cap: adder.commission_cap?.toString() || '',
      manager_spo_enabled: adder.manager_spo_enabled ?? false,
      manager_spo_percent: adder.manager_spo_percent != null ? String(adder.manager_spo_percent) : '',
      show_to_customer: (adder as any).show_to_customer ?? false,
      is_taxable: (adder as any).is_taxable !== false,
      is_labor: (adder as any).is_labor === true,
      default_vendor_id: typeof (adder as any).default_vendor_id === 'string' ? (adder as any).default_vendor_id : '',
      default_material_source: typeof (adder as any).default_material_source === 'string' ? (adder as any).default_material_source : '',
      replaces_order_line: addOnReplaces[adder.id] ?? '',
      needs_ordering: (adder as any).needs_ordering === true,
      price_options: readPriceOptions(adder.price_options).map((o) => ({ key: o.key, label: o.label, price: String(o.price) })),
      description: adder.description ?? '',
    })
    openRules(adder)
    setShowAddAdder(true)
  }

  const deleteTemplate = async (id: string) => {
    if (!(await confirmDialog({ title: 'Delete this template?', destructive: true }))) return
    
    try {
      const response = await fetch(`/api/admin/proposals?type=template&id=${id}`, {
        method: 'DELETE',
      })
      
      if (response.ok) {
        setTemplates(prev => prev.filter(t => t.id !== id))
      }
    } catch (err) {
      console.error('Error deleting template:', err)
    }
  }

  const openEditTemplate = (template: ProposalTemplate) => {
    setEditingTemplate(template)
    setTemplateForm({
      name: template.name,
      description: template.description || '',
      accent_color: template.accent_color || '#4f46e5',
      default_scope_of_work: '',
      default_warranty_info: '',
      default_terms_conditions: '',
      is_default: template.is_default,
    })
    setShowAddTemplate(true)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-700" />
        </div>
      </div>
    )
  }

  // One list = every item (as before); several lists = the chosen list's items.
  const listItems = priceLists.length > 1 ? pricebookItems.filter((i) => i.pricebook_id === listId) : pricebookItems

  const addPriceList = async () => {
    const name = (newListName ?? '').trim()
    if (!name) return
    setSaving(true)
    try {
      const res = await fetch('/api/admin/pricing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'pricebook', name }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(out.error || 'Could not add the price list')
      } else {
        setNewListName(null)
        setListId(out.pricebook?.id ?? null)
        await loadData()
      }
    } catch {
      toast.error('Could not add the price list')
    }
    setSaving(false)
  }

  const selectedList = priceLists.find((l) => l.id === listId) ?? null

  const retireSelectedList = async (retired: boolean) => {
    if (!selectedList) return
    if (retired && !(await confirmDialog({ title: `Retire "${selectedList.name}"?`, description: 'It is hidden from new quotes and from the price list pickers. Customers and quotes already using it keep it, and old quotes and invoices do not change. You can restore it any time.' }))) return
    setSaving(true)
    try {
      const res = await fetch('/api/admin/pricing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'pricebook_retire', id: selectedList.id, retired }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(out.error || (retired ? 'Could not retire the price list' : 'Could not restore the price list'))
      else await loadData()
    } catch {
      toast.error('Could not save. Try again.')
    }
    setSaving(false)
  }

  const deleteSelectedList = async () => {
    if (!selectedList) return
    if (!(await confirmDialog({ title: `Delete "${selectedList.name}"?`, description: 'This removes the list and its items. It is only allowed when no customer, quote or job uses it; otherwise retire it instead.', destructive: true }))) return
    setSaving(true)
    try {
      const res = await fetch(`/api/admin/pricing?type=pricebook&id=${encodeURIComponent(selectedList.id)}`, { method: 'DELETE' })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(out.error || 'Could not delete the price list')
      else {
        setListId(null)
        await loadData()
      }
    } catch {
      toast.error('Could not delete. Try again.')
    }
    setSaving(false)
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="mb-6">
          <SettingsBackLink />
        </div>
        <PriceBookTabs active="items" showServicePrices={canEditPriceLists(myRole)} />

        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">{t(orgProfile, 'proposalSettings')}</h1>
            <p className="text-gray-700 mt-1">Manage pricing visibility, {addOnsLc}, and templates</p>
          </div>
        </div>

        {/* Price list: one dropdown (+ add). Shown once a company has, or wants, more than one. */}
        {activeTab !== 'templates' && (
          <div className="mb-6 flex flex-wrap items-end gap-3">
            {priceLists.length > 1 && (
              <div>
                <label htmlFor="price-list" className="block text-sm font-medium text-gray-900 mb-1">Price list</label>
                <select
                  id="price-list"
                  value={listId ?? ''}
                  onChange={(e) => setListId(e.target.value)}
                  className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-base text-gray-900"
                >
                  {priceLists.filter((l) => !l.retired_at).map((l) => (
                    <option key={l.id} value={l.id}>{l.name}{l.is_default ? ' (standard)' : ''}</option>
                  ))}
                  {priceLists.some((l) => l.retired_at) && (
                    <optgroup label="Retired">
                      {priceLists.filter((l) => l.retired_at).map((l) => (
                        <option key={l.id} value={l.id}>{l.name} (retired)</option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
            )}
            {priceLists.length > 1 && canEditPriceLists(myRole) && selectedList && !selectedList.is_default && (
              <>
                {selectedList.retired_at ? (
                  <button type="button" disabled={saving} onClick={() => void retireSelectedList(false)} className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
                    Restore
                  </button>
                ) : (
                  <button type="button" disabled={saving} onClick={() => void retireSelectedList(true)} className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
                    Retire
                  </button>
                )}
                <button type="button" disabled={saving} onClick={() => void deleteSelectedList()} className="min-h-[44px] px-4 border border-red-200 rounded-lg text-sm font-medium text-red-700 hover:bg-red-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
                  Delete
                </button>
              </>
            )}
            {selectedList?.retired_at && (
              <p className="basis-full text-sm text-gray-900">This list is retired: it is hidden from new quotes. Customers and quotes already using it keep it. Restore it to add items.</p>
            )}
            {!canEditPriceLists(myRole) ? null : newListName === null ? (
              <button type="button" onClick={() => setNewListName('')} className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-900 hover:bg-gray-50">
                + New price list
              </button>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="new-price-list" className="block text-sm font-medium text-gray-900 mb-1">Name (e.g. Builder)</label>
                  <input id="new-price-list" autoFocus value={newListName} onChange={(e) => setNewListName(e.target.value)} maxLength={PRICE_LIST_NAME_MAX} className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-base" />
                </div>
                <button type="button" disabled={saving || !newListName.trim()} onClick={() => void addPriceList()} className="min-h-[44px] px-4 bg-brand-700 text-white rounded-lg text-sm font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400">Add</button>
                <button type="button" onClick={() => setNewListName(null)} className="min-h-[44px] px-4 text-sm text-gray-900">Cancel</button>
              </div>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 mb-6 border-b">
          {[
            { id: 'pricing', label: 'Pricing Visibility' },
            { id: 'adders', label: addOns },
            { id: 'templates', label: 'PDF Templates' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as Tab)}
              className={`px-6 py-3 font-medium text-sm border-b-2 -mb-px ${
                activeTab === tab.id
                  ? 'border-brand-700 text-brand-700'
                  : 'border-transparent text-gray-700 hover:text-gray-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Pricing Visibility Tab */}
        {activeTab === 'pricing' && (
          <div className="bg-white rounded-xl shadow-sm border overflow-hidden">
            <div className="p-4 bg-amber-50 border-b border-amber-100">
              <p className="text-sm text-amber-800">
                <strong>Note:</strong> Control which roles can see pricing details. Customer-facing proposals only show the total, never line item pricing.
              </p>
            </div>
            <table className="w-full">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase">Item</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase">Category</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-700 uppercase">Price</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase">Visibility</th>
                  {isRoofing && <th className="px-6 py-3 text-center text-xs font-medium text-gray-700 uppercase">Is {addOn}</th>}
                  <th className="px-6 py-3 text-center text-xs font-medium text-gray-700 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {listItems.filter(i => i.active).map((item) => (
                  <tr key={item.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 font-medium text-gray-900">{item.name}</td>
                    <td className="px-6 py-4 text-gray-700">{item.category}</td>
                    <td className="px-6 py-4 text-right text-gray-900">${item.unit_price.toFixed(2)}/{unitLabelForDisplay(item.unit)}</td>
                    <td className="px-6 py-4">
                      <select
                        value={item.visibility || 'sales_reps'}
                        disabled={!canWrite}
                        onChange={(e) => updateItemVisibility(item.id, e.target.value)}
                        className="px-3 py-1 border border-gray-300 rounded-lg text-sm"
                      >
                        {visibilityOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </td>
                    {isRoofing && <td className="px-6 py-4 text-center">
                      <input
                        type="checkbox"
                        checked={item.is_adder}
                        disabled={!canWrite}
                        onChange={(e) => toggleAdder(item.id, e.target.checked)}
                        className="w-4 h-4 rounded border-gray-300 text-brand-700"
                      />
                    </td>}
                    <td className="px-6 py-4 text-center">
                      {canWrite && <div className="flex items-center justify-center gap-1">
                        <button
                          onClick={() => openEditAdder(item)}
                          className="p-1.5 text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded"
                          title="Edit"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                          </svg>
                        </button>
                        <button
                          onClick={() => deleteAdder(item.id)}
                          className="p-1.5 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded"
                          title="Delete"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Adders Tab */}
        {activeTab === 'adders' && (
          <div>
            {canWrite && <div className="flex justify-end mb-4">
              <button
                onClick={() => {
                  setEditingAdder(null)
                  setAdderForm(emptyAdderForm(defaultShowToCustomer(orgProfile)))
                  openRules(null)
                  setShowAddAdder(true)
                }}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800"
              >
                + Add New {addOn}
              </button>
            </div>}

            <div className="bg-white rounded-xl shadow-sm border overflow-hidden">
              <div className="p-4 bg-blue-50 border-b border-blue-100">
                <p className="text-sm text-blue-800">
                  {roofingOr(orgProfile, 'Adders are add-on items that sales reps can quickly add to proposals. They appear in a separate section for easy selection.', 'Items are what your reps pick from when they build a quote.')}
                </p>
              </div>
              
              {listItems.filter(i => (!isRoofing || i.is_adder) && i.active).length === 0 ? (
                <div className="p-12 text-center">
                  <p className="text-gray-700 mb-4">No {addOnsLc} configured yet</p>
                  {canWrite && (
                  <button
                    onClick={() => {
                      setEditingAdder(null)
                      setAdderForm(emptyAdderForm(defaultShowToCustomer(orgProfile)))
                      openRules(null)
                      setShowAddAdder(true)
                    }}
                    className="px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800"
                  >
                    Create First {addOn}
                  </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-6">
                  {listItems.filter(i => (!isRoofing || i.is_adder) && i.active).map((item) => (
                    <div key={item.id} className="border rounded-xl p-4 hover:border-brand-200">
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-medium text-gray-900">{item.name}</h3>
                          <p className="text-sm text-gray-700">{item.adder_category || item.category}</p>
                        </div>
                        {canWrite && (
                        <div className="flex gap-1">
                          <button
                            onClick={() => openEditAdder(item)}
                            className="text-brand-700 hover:text-brand-800 p-1"
                            title="Edit"
                          >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                          </button>
                          <button
                            onClick={() => deleteAdder(item.id)}
                            className="text-red-500 hover:text-red-700 p-1"
                            title="Delete"
                          >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                        )}
                      </div>
                      {item.price_type === 'percentage' ? (
                        <p className="text-lg font-bold text-brand-700 mt-2">
                          {item.unit_price}% <span className="text-sm font-normal text-gray-600">of total</span>
                        </p>
                      ) : (
                        <>
                          <p className="text-lg font-bold text-brand-700 mt-2">
                            {readPriceOptions(item.price_options).length > 0 ? 'from ' : ''}${(item.unit_price || 0).toFixed(2)}{' '}
                            <span className="text-sm font-normal text-gray-600">per {unitLabelForDisplay(item.unit)}</span>
                          </p>
                          {readPriceOptions(item.price_options).length > 0 && (
                            <p className="text-sm text-gray-900">{readPriceOptions(item.price_options).map((o) => `${o.label} $${o.price}`).join(' · ')}</p>
                          )}
                        </>
                      )}
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {item.price_type === 'percentage' && (
                          <span className="px-2 py-0.5 bg-amber-100 text-amber-700 text-xs rounded-full">
                            Percentage-based
                          </span>
                        )}
                        {item.is_commissionable ? (
                          <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full">
                            Commissionable
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 bg-gray-100 text-gray-700 text-xs rounded-full">
                            Non-commissionable
                          </span>
                        )}
                        {item.manager_spo_enabled && (
                          <span className="px-2 py-0.5 bg-brand-100 text-brand-900 text-xs rounded-full">
                            Manager SPO
                          </span>
                        )}
                      </div>
                      {/* Commission Details */}
                      {item.is_commissionable && (item.commission_percent !== 100 || item.commission_cap) && (
                        <div className="mt-2 pt-2 border-t border-gray-100 text-xs text-gray-600">
                          {item.commission_percent !== null && item.commission_percent !== 100 && (
                            <p>Rep earns on {item.commission_percent}% of value</p>
                          )}
                          {item.commission_cap && (
                            <p>Max commissionable: ${item.commission_cap.toLocaleString()}</p>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Templates Tab */}
        {activeTab === 'templates' && (
          <div>
            {canWrite && <div className="flex justify-end mb-4">
              <button
                onClick={() => {
                  setEditingTemplate(null)
                  setTemplateForm({
                    name: '',
                    description: '',
                    accent_color: '#4f46e5',
                    default_scope_of_work: '',
                    default_warranty_info: '',
                    default_terms_conditions: '',
                    is_default: false,
                  })
                  setShowAddTemplate(true)
                }}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800"
              >
                + Create Template
              </button>
            </div>}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {templates.map((template) => (
                <div key={template.id} className="bg-white rounded-xl shadow-sm border overflow-hidden">
                  <div 
                    className="h-24 flex items-center justify-center text-white font-bold text-xl"
                    style={{ backgroundColor: template.accent_color || '#4f46e5' }}
                  >
                    {template.name}
                  </div>
                  <div className="p-4">
                    <div className="flex items-center gap-2 mb-2">
                      <h3 className="font-semibold text-gray-900">{template.name}</h3>
                      {template.is_default && (
                        <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full">Default</span>
                      )}
                    </div>
                    <p className="text-sm text-gray-700 mb-4">{template.description || 'No description'}</p>
                    {canWrite && <div className="flex gap-2">
                      <button
                        onClick={() => openEditTemplate(template)}
                        className="flex-1 px-3 py-2 text-sm font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => deleteTemplate(template.id)}
                        className="px-3 py-2 text-sm font-medium text-red-600 border border-red-200 rounded-lg hover:bg-red-50"
                      >
                        Delete
                      </button>
                    </div>}
                  </div>
                </div>
              ))}

              {templates.length === 0 && (
                <div className="col-span-full bg-white rounded-xl shadow-sm border p-12 text-center">
                  <p className="text-gray-700 mb-4">No templates created yet</p>
                  {canWrite && (
                  <button
                    onClick={() => setShowAddTemplate(true)}
                    className="px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800"
                  >
                    Create First Template
                  </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Add/Edit Adder Modal */}
        {showAddAdder && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
              <div className="p-6 border-b sticky top-0 bg-white z-10">
                <h2 className="text-xl font-bold text-gray-900">{editingAdder ? `Edit ${addOn}` : `Add New ${addOn}`}</h2>
              </div>
              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Name</label>
                  <input
                    type="text"
                    value={adderForm.name}
                    onChange={(e) => setAdderForm(prev => ({ ...prev, name: e.target.value }))}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    placeholder="Ridge Vent Installation"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Category</label>
                  <select
                    value={adderForm.adder_category}
                    onChange={(e) => setAdderForm(prev => ({ ...prev, adder_category: e.target.value }))}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                  >
                    {/* an existing add-on keeps showing its own category even if the profile's list doesn't have it */}
                    {(pricebookProfile.adderCategories.includes(adderForm.adder_category) || !adderForm.adder_category
                      ? pricebookProfile.adderCategories
                      : [...pricebookProfile.adderCategories, adderForm.adder_category]
                    ).map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>

                {/* Price Type Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Price Type</label>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="price_type"
                        value="fixed"
                        checked={adderForm.price_type === 'fixed'}
                        onChange={() => setAdderForm(prev => ({ ...prev, price_type: 'fixed' }))}
                        className="w-4 h-4 text-brand-700 border-gray-300"
                      />
                      <span className="text-sm text-gray-700">Fixed Amount ($)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="price_type"
                        value="percentage"
                        checked={adderForm.price_type === 'percentage'}
                        onChange={() => setAdderForm(prev => ({ ...prev, price_type: 'percentage' }))}
                        className="w-4 h-4 text-brand-700 border-gray-300"
                      />
                      <span className="text-sm text-gray-700">% of Total Price</span>
                    </label>
                  </div>
                </div>

                {adderForm.price_type === 'fixed' ? (
                  <>
                    {/* Unit Selection */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Unit</label>
                      <select
                        value={adderForm.unit}
                        onChange={(e) => setAdderForm(prev => ({ ...prev, unit: e.target.value }))}
                        className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                      >
                        {pricebookProfile.units
                          // roof-square units only with squares pricing on, or when this add-on already uses one
                          .filter((u) => squaresOn || (u.value !== 'square' && u.value !== 'sqft') || adderForm.unit === u.value)
                          .map((u) => (
                            <option key={u.value} value={u.value}>{u.label}</option>
                          ))}
                        {/* an existing add-on keeps its own unit even if the profile's list doesn't have it */}
                        {adderForm.unit && !pricebookProfile.units.some((u) => u.value === adderForm.unit) && <option value={adderForm.unit}>{unitLabelForDisplay(adderForm.unit)}</option>}
                      </select>
                      {adderForm.unit === 'per_sqft' && (
                        <p className="text-xs text-gray-700 mt-2">
                          Use for materials priced by coverage area that differs from roof size (e.g. 760 sq ft siding on a 10-square roof).
                          Reps enter square feet on the proposal; it is not tied to roof squares.
                        </p>
                      )}
                    </div>

                    {/* Size options: optional named prices; the rep taps one on the quote */}
                    <div className="p-4 border border-gray-200 rounded-lg">
                      <p className="text-sm font-medium text-gray-900">Sizes (optional)</p>
                      <p className="text-xs text-gray-600 mb-3">For items priced by size, e.g. Small lot $45, Large lot $80. The rep taps one on the quote.</p>
                      {adderForm.price_options.map((o, idx) => (
                        <div key={o.key ?? `new-${idx}`} className="flex items-center gap-2 mb-2">
                          <input
                            aria-label="Size name"
                            value={o.label}
                            maxLength={60}
                            placeholder="Small lot"
                            onChange={(e) => setAdderForm((prev) => ({ ...prev, price_options: prev.price_options.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)) }))}
                            className="min-h-[44px] flex-1 min-w-0 px-3 border border-gray-300 rounded-lg text-base"
                          />
                          <input
                            aria-label="Size price"
                            inputMode="decimal"
                            value={o.price}
                            placeholder="45"
                            onChange={(e) => setAdderForm((prev) => ({ ...prev, price_options: prev.price_options.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)) }))}
                            className="min-h-[44px] w-24 px-3 border border-gray-300 rounded-lg text-base"
                          />
                          <button
                            type="button"
                            aria-label="Remove size"
                            onClick={() => setAdderForm((prev) => ({ ...prev, price_options: prev.price_options.filter((_, i) => i !== idx) }))}
                            className="min-h-[44px] min-w-[44px] text-red-600 text-xl"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => setAdderForm((prev) => ({ ...prev, price_options: [...prev.price_options, { label: '', price: '' }] }))}
                        className="min-h-[44px] px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-900 hover:bg-gray-50"
                      >
                        + Add a size
                      </button>
                      {adderForm.price_options.length > 0 && (
                        <p className="text-xs text-gray-600 mt-2">With sizes, the selling price below is ignored; the lowest size shows as “from”.</p>
                      )}
                    </div>

                    {showRules && (
                      <ItemPricingRules
                        value={rulesForm}
                        onChange={setRulesForm}
                        unit={adderForm.unit}
                        hasSizes={adderForm.price_options.length > 0}
                        canSeeCosts={canSeeCosts}
                        kitChoices={listItems.filter((i) => i.active && i.id !== editingAdder?.id).map((i) => ({ id: i.id, name: i.name }))}
                      />
                    )}

                    <div>
                      <label htmlFor="adder-description" className="block text-sm font-medium text-gray-900 mb-1">Notes on the quote (optional)</label>
                      <textarea
                        id="adder-description"
                        rows={2}
                        maxLength={500}
                        value={adderForm.description}
                        onChange={(e) => setAdderForm((prev) => ({ ...prev, description: e.target.value }))}
                        placeholder="e.g. Only charged when more than one load is needed"
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                      />
                    </div>

                    {/* Cost, markup and the price calculated from them: only people with reports:financials (the server ignores cost fields from anyone else). */}
                    {canSeeCosts && (
                    <>
                    {/* Cost Inputs */}
                    <div className="p-4 bg-gray-50 rounded-lg">
                      <p className="text-sm font-medium text-gray-700 mb-3">Your Costs (per {unitLabelForDisplay(adderForm.unit)})</p>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs text-gray-700 mb-1">Material Cost</label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600">$</span>
                            <input
                              type="number"
                              step="0.01"
                              value={adderForm.material_cost}
                              onChange={(e) => setAdderForm(prev => ({ ...prev, material_cost: e.target.value }))}
                              className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
                              placeholder="25.00"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-700 mb-1">Labor Cost</label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600">$</span>
                            <input
                              type="number"
                              step="0.01"
                              value={adderForm.labor_cost}
                              onChange={(e) => setAdderForm(prev => ({ ...prev, labor_cost: e.target.value }))}
                              className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
                              placeholder="25.00"
                            />
                          </div>
                        </div>
                      </div>
                      {(adderForm.material_cost || adderForm.labor_cost) && (
                        <div className="mt-3 pt-3 border-t border-gray-200">
                          <div className="flex justify-between text-sm">
                            <span className="text-gray-600">Total Cost:</span>
                            <span className="font-semibold text-gray-900">
                              ${((parseFloat(adderForm.material_cost) || 0) + (parseFloat(adderForm.labor_cost) || 0)).toFixed(2)}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Profit Margin */}
                    <div className="p-4 bg-green-50 border border-green-200 rounded-lg">
                      <div className="flex items-center gap-2 mb-2">
                        <label className="text-sm font-medium text-green-800">Profit Markup</label>
                        <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-medium rounded-full">Admin Only</span>
                      </div>
                      <p className="text-xs text-green-600 mb-3">
                        This percentage is added to your costs to calculate the selling price. (0-1000%)
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          step="1"
                          min="0"
                          max="1000"
                          value={adderForm.profit_margin_percent}
                          onChange={(e) => setAdderForm(prev => ({ ...prev, profit_margin_percent: e.target.value }))}
                          className="w-24 px-3 py-2 border border-green-300 rounded-lg text-right bg-white text-lg font-semibold"
                          placeholder="50"
                        />
                        <span className="text-green-700 font-medium text-lg">%</span>
                      </div>
                    </div>

                    {/* Calculated Selling Price */}
                    {(adderForm.material_cost || adderForm.labor_cost) && adderForm.profit_margin_percent && (
                      <div className="p-4 bg-brand-50 border border-brand-200 rounded-lg">
                        <div className="flex justify-between items-center">
                          <div>
                            <p className="text-sm font-medium text-brand-900">Calculated Selling Price</p>
                            <p className="text-xs text-brand-700">
                              Cost ${((parseFloat(adderForm.material_cost) || 0) + (parseFloat(adderForm.labor_cost) || 0)).toFixed(2)} + {adderForm.profit_margin_percent}% markup
                            </p>
                          </div>
                          <p className="text-2xl font-bold text-brand-800">
                            ${(((parseFloat(adderForm.material_cost) || 0) + (parseFloat(adderForm.labor_cost) || 0)) * (1 + (parseFloat(adderForm.profit_margin_percent) || 0) / 100)).toFixed(2)}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Or set price directly */}
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <div className="w-full border-t border-gray-300"></div>
                      </div>
                      <div className="relative flex justify-center text-sm">
                        <span className="px-2 bg-white text-gray-700">or set price directly</span>
                      </div>
                    </div>
                    </>
                    )}

                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Selling Price (per {unitLabelForDisplay(adderForm.unit)})</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600">$</span>
                        <input
                          type="number"
                          step="0.01"
                          value={adderForm.unit_price}
                          onChange={(e) => setAdderForm(prev => ({ ...prev, unit_price: e.target.value }))}
                          className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg"
                          placeholder="75.00"
                        />
                      </div>
                      <p className="text-xs text-gray-700 mt-1">
                        Override the calculated price or enter directly if not using cost + markup.
                      </p>
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Percentage of Total (%)</label>
                    <div className="relative">
                      <input
                        type="number"
                        step="0.1"
                        value={adderForm.unit_price}
                        onChange={(e) => setAdderForm(prev => ({ ...prev, unit_price: e.target.value }))}
                        className="w-full px-4 py-2 pr-8 border border-gray-300 rounded-lg"
                        placeholder="5"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-600">%</span>
                    </div>
                    <p className="text-xs text-gray-700 mt-1">
                      This {addOnLc} will be calculated as a percentage of the proposal subtotal
                    </p>
                  </div>
                )}

                {/* Sales tax default (lib/sales-tax.ts) */}
                <div className="pt-4 border-t">
                  <label className="flex items-start gap-3 p-4 rounded-lg border-2 cursor-pointer transition-all hover:border-brand-200">
                    <input
                      type="checkbox"
                      checked={adderForm.is_taxable}
                      onChange={(e) => setAdderForm(prev => ({ ...prev, is_taxable: e.target.checked }))}
                      className="w-5 h-5 mt-0.5 rounded border-gray-300 text-brand-700"
                    />
                    <div>
                      <span className="text-sm font-medium text-gray-900">Taxable</span>
                      <p className="text-sm text-[#2c2c2a] mt-0.5">
                        Charge sales tax on this item when your company uses sales tax rates. Can be changed on each quote line.
                      </p>
                    </div>
                  </label>
                </div>

                {/* Labor: a pricing or labor charge the crew does not install; hidden from the run sheet and the truck load list (lib/labor-line.ts) */}
                <div className="pt-4 border-t">
                  <label className="flex min-h-[44px] items-start gap-3 p-4 rounded-ui border-2 cursor-pointer transition-all hover:border-brand-200">
                    <input
                      type="checkbox"
                      checked={adderForm.is_labor}
                      onChange={(e) => setAdderForm(prev => ({ ...prev, is_labor: e.target.checked }))}
                      className="w-5 h-5 mt-0.5 rounded-ui border-gray-300 text-brand-700"
                      data-testid="is-labor"
                    />
                    <div>
                      <span className="text-sm font-medium text-gray-900">Labor (not shown on crew sheets)</span>
                      <p className="text-sm text-[#2c2c2a] mt-0.5">
                        A labor or pricing charge, not something the crew installs or loads. It stays on the quote and invoice but is left off the crew run sheet and the truck load list.
                      </p>
                    </div>
                  </label>
                </div>

                {/* Usually ordered from: the supplier this item's sold line goes to on the job's materials order (lib/material-sourcing.ts) */}
                {orgProfile.id === 'roofing' && !adderForm.is_labor && adderForm.price_type !== 'percentage' && (
                  <div className="pt-4 border-t">
                    <label className="block">
                      <span className="block text-sm font-medium text-gray-900">Usually ordered from</span>
                      <select
                        value={adderForm.default_vendor_id ? `v:${adderForm.default_vendor_id}` : adderForm.default_material_source ? `s:${adderForm.default_material_source}` : ''}
                        onChange={(e) => {
                          const v = e.target.value
                          setAdderForm(prev => ({ ...prev, default_vendor_id: v.startsWith('v:') ? v.slice(2) : '', default_material_source: v.startsWith('s:') ? v.slice(2) : '' }))
                        }}
                        className="mt-1 block w-full min-h-[44px] rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-gray-900"
                        data-testid="default-vendor"
                      >
                        <option value="">Not set (confirm on each job)</option>
                        {supplierOptions.map((v) => (
                          <option key={v.id} value={`v:${v.id}`}>Usually: {v.name}</option>
                        ))}
                        {adderForm.default_vendor_id && !supplierOptions.some((v) => v.id === adderForm.default_vendor_id) && (
                          <option value={`v:${adderForm.default_vendor_id}`}>A supplier that is no longer active</option>
                        )}
                        <option value="s:installer">Usually: installer supplies</option>
                        <option value="s:customer">Usually: customer supplies</option>
                        <option value="s:stock">Usually: from our stock</option>
                      </select>
                      <p className="text-sm text-[#2c2c2a] mt-1">
                        When a job sells this item, its line goes on this supplier&apos;s order (or is left off every order when the installer, the customer or our stock supplies it). The job can still pick otherwise. Not set: the line waits under &ldquo;Confirm before ordering&rdquo;.
                      </p>
                    </label>
                  </div>
                )}

                {/* Replaces this order line: a sold line from this item takes the place of a computed roof line (lib/materials-order-addons.ts) */}
                {orgProfile.id === 'roofing' && !adderForm.is_labor && adderForm.price_type !== 'percentage' && (
                  <div className="pt-4 border-t">
                    <label className="block">
                      <span className="block text-sm font-medium text-gray-900">Replaces this order line</span>
                      <select
                        value={adderForm.replaces_order_line}
                        onChange={(e) => setAdderForm(prev => ({ ...prev, replaces_order_line: e.target.value }))}
                        className="mt-1 block w-full min-h-[44px] rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-gray-900"
                        data-testid="replaces-order-line"
                      >
                        <option value="">None</option>
                        {COMPUTED_ORDER_LINES.map((l) => (
                          <option key={l.key} value={l.key}>{l.label}</option>
                        ))}
                      </select>
                      <p className="text-sm text-[#2c2c2a] mt-1">
                        When a job sells this item, that line is left off the materials order (this item is ordered instead). Ops can still use the line on a job.
                      </p>
                    </label>
                  </div>
                )}

                {/* Needs ordering: the sold line decides whether a job has a materials step (not for roofing, which orders on every job) */}
                {orgProfile.id !== 'roofing' && (
                  <div className="pt-4 border-t">
                    <label className="flex min-h-[44px] items-start gap-3 p-4 rounded-lg border-2 cursor-pointer transition-all hover:border-brand-200">
                      <input
                        type="checkbox"
                        checked={adderForm.needs_ordering}
                        onChange={(e) => setAdderForm(prev => ({ ...prev, needs_ordering: e.target.checked }))}
                        className="w-5 h-5 mt-0.5 rounded border-gray-300 text-brand-700"
                        data-testid="needs-ordering"
                      />
                      <div>
                        <span className="text-sm font-medium text-gray-900">Needs ordering</span>
                        <p className="text-sm text-[#2c2c2a] mt-0.5">
                          A job that sells this item needs materials ordered (sod, plants, mulch). Jobs without one skip the ordering step.
                        </p>
                      </div>
                    </label>
                  </div>
                )}

                {/* Customer Visibility Toggle */}
                <div className="pt-4 border-t">
                  <label className="flex items-start gap-3 p-4 rounded-lg border-2 cursor-pointer transition-all hover:border-brand-200">
                    <input
                      type="checkbox"
                      checked={adderForm.show_to_customer}
                      onChange={(e) => setAdderForm(prev => ({ ...prev, show_to_customer: e.target.checked }))}
                      className="w-5 h-5 mt-0.5 rounded border-gray-300 text-brand-700"
                    />
                    <div>
                      <span className="text-sm font-medium text-gray-900">Show to Customer on Proposal</span>
                      <p className="text-xs text-gray-700 mt-0.5">
                        When enabled, this {addOnLc} will be itemized on the customer-facing proposal. 
                        When disabled, it will only be included in the total price.
                      </p>
                    </div>
                  </label>
                </div>

                {/* Commissionable Toggle */}
                <div className="pt-4 border-t">
                  <label className="block text-sm font-medium text-gray-700 mb-3">Commission Settings</label>
                  
                  <div className="space-y-2">
                    {/* Option 1: Commissionable - flows through regular comp plan */}
                    <label className={`flex items-start gap-3 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                      adderForm.is_commissionable && !adderForm.commission_percent && !adderForm.commission_cap
                        ? 'border-green-500 bg-green-50'
                        : 'border-gray-200 hover:border-gray-300'
                    }`}>
                      <input
                        type="radio"
                        name="commission_type"
                        checked={adderForm.is_commissionable && !adderForm.commission_percent && !adderForm.commission_cap}
                        onChange={() => setAdderForm(prev => ({ 
                          ...prev, 
                          is_commissionable: true,
                          commission_percent: '',
                          commission_cap: ''
                        }))}
                        className="w-4 h-4 mt-0.5 text-green-600 border-gray-300"
                      />
                      <div>
                        <span className="text-sm font-medium text-gray-900">Yes - Regular Commission</span>
                        <p className="text-xs text-gray-700 mt-0.5">
                          This {addOnLc} flows through the regular commission structure from compensation plans.
                        </p>
                      </div>
                    </label>

                    {/* Option 2: Commissionable with custom settings */}
                    <label className={`flex items-start gap-3 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                      adderForm.is_commissionable && (adderForm.commission_percent || adderForm.commission_cap)
                        ? 'border-amber-500 bg-amber-50'
                        : 'border-gray-200 hover:border-gray-300'
                    }`}>
                      <input
                        type="radio"
                        name="commission_type"
                        checked={adderForm.is_commissionable && (!!adderForm.commission_percent || !!adderForm.commission_cap)}
                        onChange={() => setAdderForm(prev => ({ 
                          ...prev, 
                          is_commissionable: true,
                          commission_percent: '100',
                          commission_cap: ''
                        }))}
                        className="w-4 h-4 mt-0.5 text-amber-600 border-gray-300"
                      />
                      <div>
                        <span className="text-sm font-medium text-gray-900">Yes - Custom Commission</span>
                        <p className="text-xs text-gray-700 mt-0.5">
                          Set a specific % or cap for this {addOnLc} (does NOT flow through regular comp plan).
                        </p>
                      </div>
                    </label>

                    {/* Option 3: Not commissionable */}
                    <label className={`flex items-start gap-3 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                      !adderForm.is_commissionable
                        ? 'border-gray-500 bg-gray-50'
                        : 'border-gray-200 hover:border-gray-300'
                    }`}>
                      <input
                        type="radio"
                        name="commission_type"
                        checked={!adderForm.is_commissionable}
                        onChange={() => setAdderForm(prev => ({ 
                          ...prev, 
                          is_commissionable: false,
                          commission_percent: '',
                          commission_cap: '',
                          manager_spo_enabled: false,
                          manager_spo_percent: '',
                        }))}
                        className="w-4 h-4 mt-0.5 text-gray-600 border-gray-300"
                      />
                      <div>
                        <span className="text-sm font-medium text-gray-900">No - Not Commissionable</span>
                        <p className="text-xs text-gray-700 mt-0.5">
                          No commission paid on this {addOnLc} (e.g., dumpsters, permits, pass-through costs).
                        </p>
                      </div>
                    </label>
                  </div>

                  {adderForm.is_commissionable && (
                    <div className="mt-4 p-4 bg-slate-50 rounded-lg border border-slate-200 space-y-3">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={adderForm.manager_spo_enabled}
                          onChange={(e) =>
                            setAdderForm((prev) => ({
                              ...prev,
                              manager_spo_enabled: e.target.checked,
                              manager_spo_percent: e.target.checked ? prev.manager_spo_percent : '',
                            }))
                          }
                          className="w-5 h-5 mt-0.5 rounded border-gray-300 text-brand-700"
                        />
                        <div>
                          <span className="text-sm font-medium text-gray-900">Manager SPO</span>
                          <p className="text-xs text-gray-600 mt-0.5">
                            When enabled, eligible management roles earn a separate % of this {addOnLc}&apos;s selling
                            price (sales performance override). Roles: {getManagerSpoRoleSummary()}.
                          </p>
                        </div>
                      </label>
                      {adderForm.manager_spo_enabled && (
                        <div className="ml-8">
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Manager SPO %
                          </label>
                          <div className="relative w-32">
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="0.1"
                              value={adderForm.manager_spo_percent}
                              onChange={(e) =>
                                setAdderForm((prev) => ({ ...prev, manager_spo_percent: e.target.value }))
                              }
                              className="w-full px-3 py-2 pr-8 border border-gray-300 rounded-lg text-sm"
                              placeholder="0"
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-600 text-sm">%</span>
                          </div>
                          <p className="text-xs text-gray-700 mt-1">
                            % of this {addOnLc} line&apos;s selling price for eligible managers (independent of rep
                            commission settings above).
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Custom Commission Settings - shown when custom is selected */}
                  {adderForm.is_commissionable && (adderForm.commission_percent || adderForm.commission_cap) && (
                    <div className="mt-4 ml-7 p-4 bg-amber-50 rounded-lg space-y-4">
                      <h4 className="text-sm font-medium text-amber-800">Custom Commission Settings</h4>
                      
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Commission Percentage
                        </label>
                        <div className="relative w-32">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            value={adderForm.commission_percent}
                            onChange={(e) => setAdderForm(prev => ({ ...prev, commission_percent: e.target.value }))}
                            className="w-full px-3 py-2 pr-8 border border-gray-300 rounded-lg text-sm"
                            placeholder="100"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-600 text-sm">%</span>
                        </div>
                        <p className="text-xs text-gray-700 mt-1">
                          What percentage of this {addOnLc} counts toward commission (e.g., 50% means rep earns on half the value)
                        </p>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Commission Cap (Optional)
                        </label>
                        <div className="relative w-40">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600 text-sm">$</span>
                          <input
                            type="number"
                            min="0"
                            step="100"
                            value={adderForm.commission_cap}
                            onChange={(e) => setAdderForm(prev => ({ ...prev, commission_cap: e.target.value }))}
                            className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
                            placeholder="No cap"
                          />
                        </div>
                        <p className="text-xs text-gray-700 mt-1">
                          Maximum amount of this {addOnLc} that counts toward commission. Leave empty for no cap.
                        </p>
                      </div>

                      {/* Example calculation */}
                      {adderForm.unit_price && (
                        <div className="p-3 bg-white rounded-lg border border-amber-200">
                          <p className="text-xs font-medium text-gray-700 mb-1">Example:</p>
                          <p className="text-xs text-gray-600">
                            {(() => {
                              const price = parseFloat(adderForm.unit_price) || 0
                              const percent = parseFloat(adderForm.commission_percent) || 100
                              const cap = adderForm.commission_cap ? parseFloat(adderForm.commission_cap) : null
                              
                              let commissionable = price * (percent / 100)
                              if (cap && commissionable > cap) {
                                commissionable = cap
                              }
                              
                              return (
                                <>
                                  If rep adds ${price.toLocaleString()}: 
                                  {cap && price * (percent / 100) > cap ? (
                                    <> min(${(price * percent / 100).toLocaleString()}, ${cap.toLocaleString()}) = </>
                                  ) : (
                                    <> ${price.toLocaleString()} × {percent}% = </>
                                  )}
                                  <span className="font-medium text-amber-700">
                                    ${commissionable.toLocaleString()} commissionable
                                  </span>
                                </>
                              )
                            })()}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="p-6 border-t flex justify-end gap-3">
                <button
                  onClick={() => {
                    setShowAddAdder(false)
                    setEditingAdder(null)
                  }}
                  className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-900"
                >
                  Cancel
                </button>
                <button
                  onClick={saveAdder}
                  disabled={saving || !adderForm.name}
                  className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {saving ? 'Saving...' : (editingAdder ? 'Save Changes' : `Add ${addOn}`)}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Add/Edit Template Modal */}
        {showAddTemplate && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
              <div className="p-6 border-b">
                <h2 className="text-xl font-bold text-gray-900">
                  {editingTemplate ? 'Edit Template' : 'Create Template'}
                </h2>
              </div>
              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Template Name</label>
                  <input
                    type="text"
                    value={templateForm.name}
                    onChange={(e) => setTemplateForm(prev => ({ ...prev, name: e.target.value }))}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    placeholder="Standard Proposal"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Description</label>
                  <input
                    type="text"
                    value={templateForm.description}
                    onChange={(e) => setTemplateForm(prev => ({ ...prev, description: e.target.value }))}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    placeholder={templateHints.description}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Accent Color</label>
                  <div className="flex gap-3">
                    {['#4f46e5', '#059669', '#dc2626', '#7c3aed', '#0891b2', '#ea580c', '#000000'].map((color) => (
                      <button
                        key={color}
                        onClick={() => setTemplateForm(prev => ({ ...prev, accent_color: color }))}
                        className={`w-10 h-10 rounded-full border-2 ${templateForm.accent_color === color ? 'border-gray-900 scale-110' : 'border-transparent'}`}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Default Scope of Work</label>
                  <textarea
                    value={templateForm.default_scope_of_work}
                    onChange={(e) => setTemplateForm(prev => ({ ...prev, default_scope_of_work: e.target.value }))}
                    rows={3}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    placeholder={templateHints.scope}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Default Warranty Info</label>
                  <textarea
                    value={templateForm.default_warranty_info}
                    onChange={(e) => setTemplateForm(prev => ({ ...prev, default_warranty_info: e.target.value }))}
                    rows={3}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    placeholder={templateHints.warranty}
                  />
                </div>
                <label className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={templateForm.is_default}
                    onChange={(e) => setTemplateForm(prev => ({ ...prev, is_default: e.target.checked }))}
                    className="w-4 h-4 rounded border-gray-300 text-brand-700"
                  />
                  <span className="text-sm text-gray-700">Set as default template</span>
                </label>
              </div>
              <div className="p-6 border-t flex justify-end gap-3">
                <button
                  onClick={() => {
                    setShowAddTemplate(false)
                    setEditingTemplate(null)
                  }}
                  className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-900"
                >
                  Cancel
                </button>
                <button
                  onClick={saveTemplate}
                  disabled={saving || !templateForm.name}
                  className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {saving ? 'Saving...' : editingTemplate ? 'Update' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
