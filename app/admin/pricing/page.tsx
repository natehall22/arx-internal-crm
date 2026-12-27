'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import { PHONE_FIELDS } from '@/components/ui/phone-cards'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import PriceBookTabs from '@/components/admin/PriceBookTabs'
import Link from 'next/link'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'

interface RoofingType {
  id: string
  name: string
  description: string | null
  pricing_unit: 'square' | 'sqft' | 'lf'
  unit_price: number
  material_cost: number | null
  labor_cost: number | null
  profit_margin_percent: number | null
  default_warranty_years: number
  color: string
  is_default: boolean
}

const UNIT_LABELS: Record<string, string> = {
  'square': 'per square (100 sq ft)',
  'sqft': 'per sq ft',
  'lf': 'per linear ft',
}

const UNIT_SHORT: Record<string, string> = {
  'square': '/sq',
  'sqft': '/sf',
  'lf': '/lf',
}

export default function AdminPricingPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  
  // Simple state
  const [roofingTypes, setRoofingTypes] = useState<RoofingType[]>([])
  
  /** Roof squares pricing switched off (Settings → Features): no "Per Square" choice, no per-square sub labor. */
  const squaresOn = useOrgFeatures().squaresPricing
  /** Which units a service type can use — the company's industry profile (lib/industry-profiles.ts; roofing = the old three). */
  const typeUnits = useOrgProfile().pricebook.serviceTypeUnits

  // Modal state
  const [showAddType, setShowAddType] = useState(false)
  const [editingType, setEditingType] = useState<RoofingType | null>(null)
  const [typeForm, setTypeForm] = useState({
    name: '',
    pricing_unit: 'square' as 'square' | 'sqft' | 'lf',
    unit_price: '',
    material_cost: '',
    labor_cost: '',
    profit_margin_percent: '',
    warranty_years: '25',
    color: '#4f46e5',
  })

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      // Load roofing types
      const rtResponse = await fetch('/api/admin/roofing-types')
      if (rtResponse.status === 401) {
        router.push('/login')
        return
      }
      if (rtResponse.status === 403) {
        toast.error('Access denied. Only admins and operations managers can access pricing.')
        router.push('/dashboard')
        return
      }
      if (rtResponse.ok) {
        const rtData = await rtResponse.json()
        setRoofingTypes(rtData.roofingTypes || [])
      }

      // Load org settings
      setLoading(false)
    } catch (error) {
      console.error('Error loading data:', error)
      setLoading(false)
    }
  }

  const saveRoofingType = async () => {
    // Calculate unit_price from costs + profit margin if costs are provided
    const materialCost = parseFloat(typeForm.material_cost) || 0
    const laborCost = parseFloat(typeForm.labor_cost) || 0
    const profitMargin = parseFloat(typeForm.profit_margin_percent) || 0
    const totalCost = materialCost + laborCost
    
    // If costs and profit margin are set, calculate the selling price
    let finalUnitPrice = parseFloat(typeForm.unit_price) || 0
    if (totalCost > 0 && profitMargin > 0) {
      finalUnitPrice = totalCost * (1 + profitMargin / 100)
    }

    if (!typeForm.name || finalUnitPrice <= 0) {
      toast.error('Please enter a name and either set costs + profit margin, or enter a price directly')
      return
    }

    setSaving(true)
    try {
      const method = editingType ? 'PATCH' : 'POST'
      const body = {
        ...(editingType && { id: editingType.id }),
        name: typeForm.name,
        pricing_unit: typeForm.pricing_unit,
        unit_price: finalUnitPrice,
        material_cost: typeForm.material_cost || null,
        labor_cost: typeForm.labor_cost || null,
        profit_margin_percent: typeForm.profit_margin_percent || null,
        default_warranty_years: typeForm.warranty_years || '25',
        color: typeForm.color,
        is_default: roofingTypes.length === 0, // First one is default
      }

      const response = await fetch('/api/admin/roofing-types', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (response.ok) {
        await loadData()
        closeModal()
      }
    } catch (err) {
      console.error('Error saving:', err)
    }
    setSaving(false)
  }

  const deleteRoofingType = async (id: string, name: string) => {
    if (!(await confirmDialog({ title: `Delete "${name}"? This cannot be undone.`, destructive: true }))) return
    
    try {
      await fetch(`/api/admin/roofing-types?id=${id}`, { method: 'DELETE' })
      setRoofingTypes(prev => prev.filter(t => t.id !== id))
    } catch (err) {
      console.error('Error deleting:', err)
    }
  }

  const setAsDefault = async (id: string) => {
    try {
      await fetch('/api/admin/roofing-types', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, is_default: true }),
      })
      setRoofingTypes(prev => prev.map(t => ({ ...t, is_default: t.id === id })))
    } catch (err) {
      console.error('Error setting default:', err)
    }
  }

  const openAddModal = () => {
    setEditingType(null)
    setTypeForm({
      name: '',
      pricing_unit: squaresOn ? 'square' : 'sqft',
      unit_price: '',
      material_cost: '',
      labor_cost: '',
      profit_margin_percent: '',
      warranty_years: '25',
      color: '#4f46e5',
    })
    setShowAddType(true)
  }

  const openEditModal = (type: RoofingType) => {
    setEditingType(type)
    setTypeForm({
      name: type.name,
      pricing_unit: type.pricing_unit || 'square',
      unit_price: type.unit_price?.toString() || '',
      material_cost: type.material_cost?.toString() || '',
      labor_cost: type.labor_cost?.toString() || '',
      profit_margin_percent: type.profit_margin_percent?.toString() || '',
      warranty_years: type.default_warranty_years?.toString() || '25',
      color: type.color || '#4f46e5',
    })
    setShowAddType(true)
  }

  const closeModal = () => {
    setShowAddType(false)
    setEditingType(null)
  }

  // Calculate selling price from cost + profit margin
  const calculateSellingPrice = (material: number | null, labor: number | null, profitPercent: number | null) => {
    const cost = (material || 0) + (labor || 0)
    if (cost === 0) return null
    const markup = profitPercent || 0
    return cost * (1 + markup / 100)
  }

  // Get placeholder based on unit
  const getPricePlaceholder = (unit: string) => {
    switch (unit) {
      case 'sqft': return '3.50'
      case 'lf': return '12.00'
      default: return '350'
    }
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

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      
      <div className={`max-w-5xl mx-auto px-4 py-8 max-sm:py-3 ${PHONE_FIELDS}`}>
        <div className="mb-6 max-sm:mb-2">
          <SettingsBackLink />
        </div>
        {/* This page only opens for admin / operations (its API says so), the same people who see the tab. */}
        <PriceBookTabs active="prices" showServicePrices />

        <div className="mb-8 max-sm:mb-3">
          <h1 className="look-h1 text-ui-title text-ink">Pricing Setup</h1>
          <p className="text-gray-700 mt-1 max-sm:hidden">Set your prices for different job types. Reps will select from these when building proposals.</p>
        </div>

        {/* Quick Start Guide - only show if no roofing types */}
        {roofingTypes.length === 0 && (
          <div className="bg-brand-700 rounded-2xl p-8 text-white mb-8 max-sm:p-4 max-sm:mb-3">
            <h2 className="text-2xl font-bold mb-2">Welcome! Let's set up your pricing.</h2>
            <p className="text-brand-100 mb-6">
              {squaresOn
                ? 'Add your first service type to get started. You can price by square (100 sq ft), per sq ft, or per linear foot.'
                : 'Add your first service type to get started.'}
            </p>
            <button
              onClick={openAddModal}
              className="px-6 py-3 bg-white text-brand-700 font-semibold rounded-xl hover:bg-brand-50"
            >
              + Add Your First Service Type
            </button>
          </div>
        )}

        {/* Service Types Section */}
        <div className="bg-white rounded-2xl shadow-sm border p-6 mb-8 max-sm:p-3 max-sm:mb-3">
          <div className="flex items-center justify-between mb-6 max-sm:mb-3 max-sm:gap-2">
            <div>
              <h2 className="text-xl font-bold text-gray-900">Service Types & Prices</h2>
              <p className="text-sm text-gray-700">What you charge customers for each type of work</p>
            </div>
            {roofingTypes.length > 0 && (
              <button
                onClick={openAddModal}
                className="px-4 py-2 bg-brand-700 text-white font-medium rounded-lg hover:bg-brand-800 max-sm:shrink-0"
              >
                + Add Type
              </button>
            )}
          </div>

          {roofingTypes.length === 0 ? (
            <div className="text-center py-8 text-gray-700">
              No service types yet. Add one to get started.
            </div>
          ) : (
            <div className="space-y-3">
              {roofingTypes.map((type) => {
                const cost = (type.material_cost || 0) + (type.labor_cost || 0)
                return (
                  <div
                    key={type.id}
                    className={`flex items-center justify-between p-4 rounded-xl border-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-1 max-sm:p-3 max-sm:break-words ${
                      type.is_default ? 'border-brand-200 bg-brand-50' : 'border-gray-100 hover:border-gray-200'
                    }`}
                  >
                    <div className="flex items-center gap-4 max-sm:min-w-0">
                      <div 
                        className="max-sm:hidden w-12 h-12 rounded-xl flex items-center justify-center"
                        style={{ backgroundColor: type.color + '20' }}
                      >
                        <svg className="w-6 h-6" fill="none" stroke={type.color} viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                        </svg>
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold text-gray-900">{type.name}</h3>
                          {type.is_default && (
                            <span className="px-2 py-0.5 bg-brand-100 text-brand-800 text-xs font-medium rounded-full">
                              Default
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-gray-700">
                          {type.default_warranty_years} year warranty
                          {type.profit_margin_percent != null && (
                            <span className="ml-2 text-green-600 font-medium">• {type.profit_margin_percent}% profit</span>
                          )}
                        </p>
                        {cost > 0 && (
                          <p className="text-xs text-gray-600">
                            Cost: ${cost.toLocaleString()} → Sells at ${(type.unit_price || 0).toLocaleString()}
                          </p>
                        )}
                      </div>
                    </div>
                    
                    <div className="flex items-center gap-6 max-sm:flex-wrap max-sm:justify-between max-sm:gap-x-2 max-sm:gap-y-0 max-sm:[&>div:last-child]:ml-auto">
                      <div className="text-right max-sm:flex max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-1 max-sm:text-left">
                        <p className="text-2xl font-bold max-sm:text-lg" style={{ color: type.color }}>
                          ${(type.unit_price || 0).toLocaleString(undefined, { minimumFractionDigits: type.pricing_unit === 'square' ? 0 : 2 })}
                        </p>
                        <p className="text-xs text-gray-600">{UNIT_LABELS[type.pricing_unit] || 'per square'}</p>
                      </div>
                      
                      <div className="flex items-center gap-2">
                        {!type.is_default && (
                          <button
                            onClick={() => setAsDefault(type.id)}
                            className="px-3 py-1.5 text-sm text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded-lg"
                            title="Set as default"
                          >
                            Set Default
                          </button>
                        )}
                        <button
                          onClick={() => openEditModal(type)}
                          className="p-2 text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded-lg"
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                          </svg>
                        </button>
                        <button
                          onClick={() => deleteRoofingType(type.id, type.name)}
                          className="p-2 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded-lg"
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Quick Links */}
        <div className="bg-gray-100 rounded-xl p-6">
          <h3 className="font-medium text-gray-900 mb-4">Related Settings</h3>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/proposals/builder"
              className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 hover:border-brand-200 hover:text-brand-700 max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
            >
              Preview Proposal Builder →
            </Link>
          </div>
        </div>
      </div>

      {/* Add/Edit Service Type Modal */}
      {showAddType && (
        <div className={`fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 ${PHONE_FIELDS}`}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b">
              <h2 className="text-xl font-bold text-gray-900">
                {editingType ? 'Edit Service Type' : 'Add Service Type'}
              </h2>
              <p className="text-sm text-[#2c2c2a]/80 mt-1">
                Set the price you charge customers for this type of work.
              </p>
            </div>
            
            <div className="p-6 space-y-5">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Service Name *
                </label>
                <input
                  type="text"
                  value={typeForm.name}
                  onChange={(e) => setTypeForm(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg text-lg"
                  placeholder={squaresOn ? 'e.g., Asphalt Shingles, Gutters, Siding' : 'Name of the service'}
                  autoFocus
                />
              </div>

              {/* Pricing Unit Selection */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  How do you price this?
                </label>
                {typeUnits.length === 0 && (
                  <p className="mb-2 text-sm text-[#2c2c2a]">
                    Service types are priced from a property measurement. Price your services (per visit, per month, per hour…) as items under Settings → Pricing &amp; price book.
                  </p>
                )}
                <div className={`grid gap-2 max-sm:grid-cols-1 ${squaresOn || typeForm.pricing_unit === 'square' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  {(typeUnits.some((u) => u.value === typeForm.pricing_unit) || !editingType
                    ? typeUnits
                    : // an existing type keeps showing its own unit even if the profile doesn't offer it
                      [...typeUnits, { value: typeForm.pricing_unit, label: typeForm.pricing_unit, desc: '' }]
                  )
                    // an existing per-square type keeps showing its own choice
                    .filter((option) => squaresOn || option.value !== 'square' || typeForm.pricing_unit === 'square')
                    .map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setTypeForm(prev => ({ ...prev, pricing_unit: option.value as any }))}
                      className={`p-3 rounded-lg border-2 text-left transition-all ${
                        typeForm.pricing_unit === option.value
                          ? 'border-brand-700 bg-brand-50'
                          : 'border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      <p className={`font-medium text-sm ${typeForm.pricing_unit === option.value ? 'text-brand-800' : 'text-gray-900'}`}>
                        {option.label}
                      </p>
                      <p className="text-xs text-[#2c2c2a]/75">{option.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Cost inputs */}
              <div className="p-4 bg-gray-50 rounded-lg">
                <p className="text-sm font-medium text-gray-700 mb-3">Your Costs</p>
                <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1 max-sm:gap-2">
                  <div>
                    <label className="block text-xs font-medium text-[#2c2c2a]/80 mb-1">Material Cost {UNIT_SHORT[typeForm.pricing_unit]}</label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#2c2c2a]/60">$</span>
                      <input
                        type="number"
                        step="0.01"
                        value={typeForm.material_cost}
                        onChange={(e) => setTypeForm(prev => ({ ...prev, material_cost: e.target.value }))}
                        className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
                        placeholder={typeForm.pricing_unit === 'square' ? '125' : '1.50'}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#2c2c2a]/80 mb-1">Labor Cost {UNIT_SHORT[typeForm.pricing_unit]}</label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#2c2c2a]/60">$</span>
                      <input
                        type="number"
                        step="0.01"
                        value={typeForm.labor_cost}
                        onChange={(e) => setTypeForm(prev => ({ ...prev, labor_cost: e.target.value }))}
                        className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
                        placeholder={typeForm.pricing_unit === 'square' ? '145' : '1.75'}
                      />
                    </div>
                  </div>
                </div>
                {(typeForm.material_cost || typeForm.labor_cost) && (
                  <div className="mt-3 pt-3 border-t border-gray-200">
                    <div className="flex justify-between text-sm">
                      <span className="text-[#2c2c2a]/80">Total Cost:</span>
                      <span className="font-semibold text-gray-900">
                        ${((parseFloat(typeForm.material_cost) || 0) + (parseFloat(typeForm.labor_cost) || 0)).toFixed(2)}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Profit Margin - Admin Only */}
              <div className="p-4 bg-green-50 border border-green-300 rounded-lg">
                <div className="flex items-center gap-2 mb-2">
                  <label className="text-sm font-medium text-[#2c2c2a]">
                    Profit Markup
                  </label>
                  <span className="px-2 py-0.5 bg-green-200 text-green-900 border border-green-300 text-xs font-semibold rounded-full">
                    Admin Only
                  </span>
                </div>
                <p className="text-xs text-[#2c2c2a]/85 mb-3">
                  This percentage is added to your costs to calculate the selling price. (0-1000%)
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="1000"
                    value={typeForm.profit_margin_percent}
                    onChange={(e) => setTypeForm(prev => ({ ...prev, profit_margin_percent: e.target.value }))}
                    className="w-24 px-3 py-2 border border-green-400 rounded-lg text-right bg-white text-lg font-semibold text-[#2c2c2a]"
                    placeholder="35"
                  />
                  <span className="text-[#2c2c2a] font-medium text-lg">%</span>
                </div>
              </div>

              {/* Calculated Selling Price */}
              {(typeForm.material_cost || typeForm.labor_cost) && typeForm.profit_margin_percent && (
                <div className="p-4 bg-brand-50 border border-brand-200 rounded-lg">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="text-sm font-medium text-[#2c2c2a]">Calculated Selling Price</p>
                      <p className="text-xs text-[#2c2c2a]/85">
                        Cost ${((parseFloat(typeForm.material_cost) || 0) + (parseFloat(typeForm.labor_cost) || 0)).toFixed(2)} + {typeForm.profit_margin_percent}% markup
                      </p>
                    </div>
                    <p className="text-2xl font-bold text-[#2c2c2a]">
                      ${(((parseFloat(typeForm.material_cost) || 0) + (parseFloat(typeForm.labor_cost) || 0)) * (1 + (parseFloat(typeForm.profit_margin_percent) || 0) / 100)).toFixed(2)}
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
                  <span className="px-2 bg-white text-[#2c2c2a]/75 font-medium">or set price directly</span>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Selling Price {UNIT_SHORT[typeForm.pricing_unit]}
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[#2c2c2a]/60 text-lg">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={typeForm.unit_price}
                    onChange={(e) => setTypeForm(prev => ({ ...prev, unit_price: e.target.value }))}
                    className="w-full pl-10 pr-4 py-3 border border-gray-300 rounded-lg text-lg font-semibold"
                    placeholder={getPricePlaceholder(typeForm.pricing_unit)}
                  />
                </div>
                <p className="text-xs text-[#2c2c2a]/80 mt-1">
                  Override the calculated price or enter directly if not using cost + markup.
                </p>
              </div>

              <div className="flex items-center justify-between max-sm:flex-col max-sm:items-start max-sm:gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Warranty</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      value={typeForm.warranty_years}
                      onChange={(e) => setTypeForm(prev => ({ ...prev, warranty_years: e.target.value }))}
                      className="w-20 px-3 py-2 border border-gray-300 rounded-lg"
                      placeholder="25"
                    />
                    <span className="text-[#2c2c2a]/80 font-medium">years</span>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Color</label>
                  <div className="flex gap-1 max-sm:flex-wrap">
                    {['#4f46e5', '#64748b', '#dc2626', '#059669', '#0891b2', '#a16207'].map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setTypeForm(prev => ({ ...prev, color }))}
                        className={`w-7 h-7 rounded-full border-2 ${typeForm.color === color ? 'border-gray-900 scale-110' : 'border-transparent'}`}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-6 border-t bg-gray-50 rounded-b-2xl flex justify-end gap-3">
              <button
                onClick={closeModal}
                className="px-5 py-2.5 border border-gray-300 rounded-lg font-medium text-[#2c2c2a] hover:bg-gray-100"
              >
                Cancel
              </button>
              <button
                onClick={saveRoofingType}
                disabled={saving || !typeForm.name || (!typeForm.unit_price && !(typeForm.material_cost || typeForm.labor_cost))}
                className="px-5 py-2.5 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
              >
                {saving ? 'Saving...' : editingType ? 'Save Changes' : 'Add Service Type'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
