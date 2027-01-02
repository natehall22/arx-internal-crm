'use client'

import Link from 'next/link'
import { useLeaveWarning } from '@/hooks/useLeaveWarning'
import AddressAutocomplete from '@/components/AddressAutocomplete'
import { categoryLabel } from '@/lib/categories'
import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useRouter, useSearchParams } from 'next/navigation'
import { Check, ChevronDown, TriangleAlert } from 'lucide-react'
import { formatDate, formatMoney, formatItemPrice, formatUnitPrice } from '@/lib/format'
import { byPackagePrice, packageQuoteLine, withOnlyPackage, startDefaultFor, startingPlan, withStartingLine, type PackageTileData } from '@/lib/quotes/package-quote'
import PackageTile, { packageMoney } from '@/components/service-plans/PackageTile'
import { monthYearLabel } from '@/lib/service-packages'
import Nav from '@/components/Nav'
import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import { ridgeHipCapOrderSummary } from '@/lib/hip-ridge-cap-squares'
import { BUNDLES_PER_SQUARE, CAP_LF_PER_BUNDLE } from '@/lib/roof-shingle-constants'
import { useOrgBrandNames, useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { GENERIC_BRAND_NAMES } from '@/lib/org-brand-client'
import { roofingOr, t } from '@/lib/org-profile'
import { BASE_TERMS, INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { SoldOverCheck } from '@/components/roof-measure/SecondLook'
import { soldOverMeasured } from '@/lib/roof-second-look'
import { findStaleSquareLines, isPerSquareUnit, keepLinesWhenRoofingTypeChanges, quoteSavedWithoutRoof } from '@/lib/proposal-line-squares'
import { formatNumericDraft, formatQty, parseDraftFloat, previewNumber } from '@/lib/numeric-input-draft'
import { toast } from '@/components/ui/toast'
import SalesTaxPicker from '@/components/proposals/SalesTaxPicker'
import { useGutterStart } from '@/components/proposals/useGutterStart'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'
import QuickPricing from '@/components/proposals/QuickPricing'
import { selectNumbers } from '@/components/proposals/selectNumbers'
import QuoteLines, { priceText, NUMBER_BOX, type QuoteLineRow } from '@/components/proposals/QuoteLines'
import AddLineRow from '@/components/proposals/AddLineRow'
import DraftNumber from '@/components/proposals/DraftNumber'
import QuotePreview from '@/components/proposals/QuotePreview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input, inputClass, Select, Textarea } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { usePhone } from '@/components/ui/more-menu'
import { canEditProposalSettings } from '@/lib/price-list-access'
import { PRICE_BOOK_HREF } from '@/lib/admin-tabs'
import { cn } from '@/lib/cn'
import FastStartSheet, { type FastStartDone } from '@/components/proposals/FastStartSheet'
import { tripChargeDue } from '@/lib/quote-margin'
import type { BuilderQuoteExtras, BuilderQuoteMargin } from '@/lib/quote-margin-server'
import { formatPhone } from '@/lib/format'
import { computeProposalTotals, isPercentageLineItem } from '@/lib/proposal-pricing-visibility'
import { hasRealPrice, hasValidItems, shownLineCents, stepState } from '@/lib/proposals/builder-total'
import { hasUntickedPricedOption, isCountedLine, nothingToCharge, TICK_AN_OPTION } from '@/lib/quotes/pricing'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { quoteCustomerFromOpportunity } from '@/lib/proposals/customer-from-opportunity'
import { DEFAULT_NEW_QUOTE_WASTE_PERCENT, bannerSquaresDisplay, builderBaseSquares, savedProposalWaste, toHalfPercent, capLineDescription, rebaseCapLines } from '@/lib/proposals/builder-squares'
import {
  LEGACY_MANUAL_DEFAULT_PERCENT,
  combinedTaxPercent,
  initialQuoteTaxRateIds,
  keptTaxRates,
  type TaxLine,
  quoteWasSent,
  legacyTaxLabel,
  readStoredTaxLines,
  taxLineLabel,
  taxRatesByIds,
  type SalesTaxSettings,
} from '@/lib/sales-tax'
import { LOOK_CLASS, quoteHeaderStyle, toneClass, type UiTone } from '@/lib/company-look'
import { describeQuantityBreaks, lineNameWithOption, moveLinesToList, perUnitPhrase, quantityWithUnit, readPriceOptions, readQuantityBreaks, overridesOf, readFrozenSmallOrderRules, readSmallOrder, resolveLinePrice, smallOrderCharges, smallOrderQuoteLine, stepDown, typedQuantity, unitLabel as getUnitLabel, unitNeedsQuantity, unitStep, unitsForArea, type PriceOption } from '@/lib/price-list'

interface PricebookItem {
  id: string
  name: string
  category: string
  unit: string
  unit_price: number
  is_adder: boolean
  adder_category: string | null
  visibility: string
  show_to_customer?: boolean
  price_type?: 'fixed' | 'percentage' | null
  image_url?: string | null
  is_taxable?: boolean | null
  pricebook_id?: string | null
  /** Size options (lib/price-list.ts): the rep taps one and its price is used. */
  price_options?: PriceOption[] | null
  /** Conditions in plain words ("only when more than one load"), copied onto the quote line. */
  description?: string | null
  /** Item pricing rules (migration 202612030010; null / missing = none): a lower price at higher quantities, a charge when the order is small, and sq ft per unit. */
  quantity_breaks?: unknown
  small_order?: unknown
  coverage_sqft?: number | string | null
  /** Cost side (present only for people who may see costs; the route strips them otherwise). Read by the margin panel. */
  cost_price?: number | string | null
  material_cost?: number | string | null
  labor_cost?: number | string | null
  components?: unknown
}

interface RoofingType {
  id: string
  name: string
  description: string | null
  price_per_square: number
  material_cost_per_square: number | null
  labor_cost_per_square: number | null
  labor_multiplier: number
  default_warranty_years: number
  default_warranty_text: string | null
  color: string
  is_default: boolean
}

interface RoofingType {
  id: string
  name: string
  description: string | null
  price_per_square: number
  material_cost_per_square: number | null
  labor_cost_per_square: number | null
  labor_multiplier: number
  default_warranty_years: number
  default_warranty_text: string | null
  color: string
  is_default: boolean
}

interface LineItem {
  id: string
  pricebook_item_id: string | null
  category: string
  name: string
  description: string
  unit: string
  quantity: number
  unit_price: number
  line_total: number
  is_adder: boolean
  show_to_customer?: boolean
  price_type?: 'fixed' | 'percentage' | null
  /** Sales tax: null = follow the default (taxed). Set from the price-book item; changeable per line. */
  taxable?: boolean | null
  /** Quote approval: the customer may tick this line on their quote link. Counts in the stored total only when optional_default_on. */
  is_optional?: boolean
  optional_default_on?: boolean
  /** The size option tapped when this line was added (sent to the server, which stamps the stored name and price). */
  price_option_key?: string | null
  price_option_name?: string | null
  price_option_price?: number | null
  /** The rep has not typed another price: the server prices this line from the price book at its quantity (quantity breaks). Client-only, sent on save. */
  price_list_follow?: boolean
  /** The server's automatic small-order charge: shown, counted in the totals, never edited or removed by hand; rebuilt on every save. */
  auto_kind?: 'small_order' | null
  /** For an automatic small-order line: the price-book item whose rule it is (client-only; the amount is edited per item). */
  small_order_item_id?: string
  /** The area (sq ft) the quantity came from when the rep typed square feet or used Measure yard. */
  measured_sqft?: number | null
  /** Waste % added to that area before rounding up (client-only, never sent; lib/quote-margin.ts). */
  waste_percent?: number | null
  /** Price lock: why this price differs from the price book (required below it). */
  price_reason?: string
  /** Recurring service line (a service plan template): kept in `recurringLines`, never in the one-time lines or totals. */
  service_plan_template_id?: string | null
  plan_start_date?: string | null
  plan_weekday?: number | null
}

/** A plan template the quote may sell as a recurring line (server-filtered: active, not hourly, takes a typed price). */
interface PlanTemplateOption {
  id: string
  name: string
  /** A package's card text (copied onto its quote line); '' for an ordinary plan. */
  description?: string
  basisLabel: string
  schedule: string
  defaultPrice: number | null
  taxable?: boolean
  /** A membership package: its card (`packageTileOf`). Null / missing = an ordinary plan. */
  package?: PackageTileData | null
}

interface ProposalForm {
  customer_name: string
  customer_email: string
  customer_phone: string
  customer_address: string
  title: string
  scope_of_work: string
  materials_description: string
  warranty_info: string
  discount_amount: number
  discount_percent: number
  tax_rate: number
  financing_available: boolean
  financing_program_id: string | null
  financing_term_months: number
  financing_rate: number
  accent_color: string
  roofing_type_id: string | null
}

interface FinancingProgramOption {
  id: string
  lender_name: string
  financing_rate: number
  term_months: number
}

/** The line the roofing-type step wrote in this session (a saved line has a database id). */
const isBaseLine = (l: { id: string }) => l.id.startsWith('roofing-')

const toCents = (value: number) => Math.round((Number(value) || 0) * 100)
const fromCents = (cents: number) => cents / 100
const ROOFING_PROPOSAL_TITLE = `${INDUSTRY_PROFILES.roofing.label} ${BASE_TERMS.proposal}`
const ROOFING_CATEGORY = INDUSTRY_PROFILES.roofing.label
// roofing-ok: roofing-only line name used only inside the roofing profile's squares-pricing flow
const FIELD_SHINGLE_LINE_NAME = 'Field Shingles'
// roofing-ok: roofing-only line name used only inside the roofing profile's squares-pricing flow
const RIDGE_CAP_LINE_NAME = 'Ridge Cap Shingles'
// roofing-ok: roofing-only line name used only inside the roofing profile's squares-pricing flow
const HIP_CAP_LINE_NAME = 'Hip Cap Shingles'

const defaultForm: ProposalForm = {
  customer_name: '',
  customer_email: '',
  customer_phone: '',
  customer_address: '',
  title: ROOFING_PROPOSAL_TITLE,
  scope_of_work: '',
  materials_description: '',
  warranty_info: '',
  discount_amount: 0,
  discount_percent: 0,
  tax_rate: LEGACY_MANUAL_DEFAULT_PERCENT,
  financing_available: false,
  financing_program_id: null,
  financing_term_months: 60,
  financing_rate: 9.99,
  accent_color: '',
  roofing_type_id: null,
}

const RIDGE_CAP_LF_PER_BUNDLE = CAP_LF_PER_BUNDLE
const HIP_CAP_LF_PER_BUNDLE = CAP_LF_PER_BUNDLE

const PRICE_LIST_CATEGORY_LABELS = [{ slug: 'addons', label: 'Add-ons' }]
const priceListCategoryLabel = (raw: string | null | undefined) => categoryLabel(raw, PRICE_LIST_CATEGORY_LABELS)

/**
 * One builder per URL. Next keeps this page mounted when only the query string changes (a quote, then "Just price it"), which
 * carried the earlier quote's lines, customer and quote id into the Scratch pad. A new key = a fresh, blank builder.
 */
export default function ProposalBuilderPage() {
  const searchParams = useSearchParams()
  return <ProposalBuilder key={searchParams.toString()} />
}

function ProposalBuilder() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const opportunityId = searchParams.get('opportunity_id') || searchParams.get('opportunity')
  const proposalIdParam = searchParams.get('proposal_id')
  const measurementId = searchParams.get('measurement_id')
  const urlSquares = searchParams.get('squares')
  const urlCustomerName = searchParams.get('customer_name')
  const urlCustomerAddress = searchParams.get('customer_address')
  
  const [loading, setLoading] = useState(true)
  const [measurementData, setMeasurementData] = useState<any>(null)
  const [saving, setSaving] = useState(false)
  const [step, setStep] = useState(1)
  /** Step 1 fields the rep has left: only those turn red when empty. */
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const leave = (k: string) => () => setTouched((prev) => ({ ...prev, [k]: true }))
  /** Phone: the material breakdown and order list on the waste step fold away. */
  const [showMaterials, setShowMaterials] = useState(false)
  /** Roof squares pricing switched off (Settings → Features): no waste-factor (squares) step, no Squares figure. */
  const orgFeatures = useOrgFeatures()
  const orgProfile = useOrgProfile()
  const squaresOn = roofingOr(orgProfile, orgFeatures.squaresPricing, false)
  /**
   * A company whose quote is not priced from a roof measurement (lawn, cleaning, builders) gets the simple quote:
   * Customer → Items (its price list) → Review. No roofing type, tear-off or waste steps; email optional. Roofing is untouched.
   */
  /** Measure gutters → "Gutters only": the simple quote, with no roof measurement, roofing type or roof lines. */
  const gutterOnly = searchParams.get('gutters') === 'only'
  const simple = !squaresOn || gutterOnly
  /** Price lock (Settings → Quotes): who may change a price, and the rep's band. Off = no price editing here, exactly as before. */
  const [priceLock, setPriceLock] = useState<{ on: boolean; bandPercent: number; free: boolean } | null>(null)
  useEffect(() => {
    void fetch('/api/proposals/price-lock', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((d) => d && setPriceLock(d)).catch(() => null)
  }, [])
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null)
  /** This quote's own small-order amounts, by price-book item (null = back to the price book's). Sent with every save; frozen on the quote. */
  const [chargeEdits, setChargeEdits] = useState<Record<string, { price: number; reason: string } | null>>({})
  /** The company's word for a proposal ("Proposal" for roofing, "Quote" for lawn / cleaning). */
  const pw = t(orgProfile, 'proposal')
  const pwLower = pw.toLowerCase()
  const rw = <T extends string>(roofing: T, other: T): T => roofingOr(orgProfile, roofing, other)
  /** The furthest step opened: a step ahead of it is never shown as done, and going back never un-does one. */
  const [reached, setReached] = useState(1)
  useEffect(() => {
    if (step >= 2) setWasteStepSeen(true)
    setReached((r) => Math.max(r, step))
    // A new step starts at its top. Not on the first load, or when the page opens on a later step by itself.
    if (touchedPage.current) window.scrollTo({ top: 0 })
  }, [step])
  useEffect(() => {
    if (!squaresOn && step === 2) setStep(3)
  }, [squaresOn, step])
  // Simple quote: the roofing steps (2 waste, 3 roofing type, 4 base price) never show; the price-list step is 5.
  useEffect(() => {
    if (simple && (step === 2 || step === 3 || step === 4)) setStep(5)
  }, [simple, step])
  const [form, setForm] = useState<ProposalForm>(defaultForm)
  const [lineItems, setLineItems] = useState<LineItem[]>([])
  /** Recurring service lines (service plans): separate from the one-time lines so no total or tax maths ever sees them. */
  const [recurringLines, setRecurringLines] = useState<LineItem[]>([])
  const [planTemplates, setPlanTemplates] = useState<PlanTemplateOption[]>([])
  /** Sales tax on the next typed line: kept from the last one. */
  const [typedTaxable, setTypedTaxable] = useState(true)
  /** A computer wide enough (1200px) to show the customer's quote beside the editing area. Mounted only then. */
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const q = window.matchMedia?.('(min-width: 1200px)')
    if (!q) return
    const sync = () => setWide(q.matches)
    sync()
    q.addEventListener('change', sync)
    return () => q.removeEventListener('change', sync)
  }, [])
  const brand = useOrgBrandNames()
  const phone = usePhone()
  /** This company's customers see a price on each line (Settings): the preview follows it. */
  const [showLinePrices, setShowLinePrices] = useState(false)
  /** The person has touched the page: until then a change in the lines is the page setting itself up, never unsaved work. */
  const touchedPage = useRef(false)
  const savedLines = useRef('')
  const [saved, setSaved] = useState(false)
  const [phoneFocus, setPhoneFocus] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const customerRef = useRef<HTMLFormElement>(null)
  /** What was just added from the price list, for a screen reader (the toast says it on screen). */
  const [addedNote, setAddedNote] = useState('')
  /** Margin panel (staff who may see costs, company switch on), sod waste default and trip rule — lib/quote-margin.ts. */
  const [quoteMargin, setQuoteMargin] = useState<BuilderQuoteMargin>(null)
  const [quoteExtras, setQuoteExtras] = useState<BuilderQuoteExtras | null>(null)
  /** The company's look (lib/company-look.ts; the builder route sends it). Plain until loaded and when off. */
  const [uiTone, setUiTone] = useState<UiTone>('plain')
  /** The colors offered first: the company's own (lib/company-look.ts quoteColor), then the one this quote was saved with. */
  const [quoteColors, setQuoteColors] = useState<string[]>([])
  const [quantityModalWasteRaw, setQuantityModalWasteRaw] = useState('')
  /** Scratch pad: Save as quote opens Fast start, then saves these lines onto the deal it made (one save, guarded by savingRef). */
  const [scratchSheetOpen, setScratchSheetOpen] = useState(false)
  const savingRef = useRef(false)
  /** Scratch pad lines were moved to the attached customer's price list: say so until the quote is saved. */
  const [listMoved, setListMoved] = useState<{ unmatched: string[] } | null>(null)
  /** The server's start dates for a new recurring line (company day): a plan a week out, a package the 1st of a month 7+ days out. */
  const [planStartDefaults, setPlanStartDefaults] = useState<{ startDefault: string | null; packageStartDefault: string | null }>({ startDefault: null, packageStartDefault: null })
  /**
   * Sales tax (lib/sales-tax.ts). `taxRateIds === null` = legacy: one rate typed on this quote, every line taxed
   * (company not set up, or an older quote being edited). Otherwise the chosen company rates on the taxable lines.
   */
  const [salesTax, setSalesTax] = useState<SalesTaxSettings | null>(null)
  const [taxRateIds, setTaxRateIds] = useState<string[] | null>(null)
  const [customerTaxExempt, setCustomerTaxExempt] = useState(false)
  /** Sales tax switched off (e.g. prices already include it): the builder says nothing about tax. Not set up (null) = the original typed rate. */
  const chargesTax = salesTax?.enabled !== false
  /** The quote as it was loaded: its stored tax rows and total, and whether the customer was sent it. */
  const [savedQuote, setSavedQuote] = useState<{ taxLines: TaxLine[] | null; total: number; sent: boolean; liveLink: boolean; taxRate: number } | null>(null)
  const [pricebookItems, setPricebookItems] = useState<PricebookItem[]>([])
  /** The company's price lists and the one this quote uses (a dropdown only when there is more than one). */
  const [priceLists, setPriceLists] = useState<Array<{ id: string; name: string; is_default: boolean }>>([])
  const [priceListId, setPriceListId] = useState<string | null>(null)
  const [quantityModalOption, setQuantityModalOption] = useState<string | null>(null)
  const [adders, setAdders] = useState<PricebookItem[]>([])
  const [selectedAdderCategory, setSelectedAdderCategory] = useState<string>('all')
  /** Phones: the "Staff only" fold, shared by the margin bar and quick pricing so no cost shows until staff open it. */
  const [staffOpen, setStaffOpen] = useState(false)
  const [userRole, setUserRole] = useState<string>('')
  const [roofingTypes, setRoofingTypes] = useState<RoofingType[]>([])
  const [selectedRoofingType, setSelectedRoofingType] = useState<RoofingType | null>(null)
  /** "No roof on this quote" (gutters, siding only): Continue adds no base price even though the deal has a roof measurement. */
  const [noRoof, setNoRoof] = useState(false)
  /** The base price line was deleted by hand on this quote: only tapping a type puts it back. */
  const [baseRemoved, setBaseRemoved] = useState(false)
  /** The quote was opened as a "No roof" one, so the choice can still be changed back and forth. */
  const [openedNoRoof, setOpenedNoRoof] = useState(false)
  /** A new quote's squares, held until we know whether the roofing-type step prices it (see the effect under loadData). */
  const [autoFill, setAutoFill] = useState<{ items: PricebookItem[]; squares: number } | null>(null)
  const [isTearOff, setIsTearOff] = useState<boolean | null>(null)
  const [tearOffOptions, setTearOffOptions] = useState<PricebookItem[]>([])
  const [selectedTearOff, setSelectedTearOff] = useState<PricebookItem | null>(null)
  const [wastePercent, setWastePercent] = useState<number>(DEFAULT_NEW_QUOTE_WASTE_PERCENT) // Default waste for a new quote
  const [wasteStepSeen, setWasteStepSeen] = useState(false)
  const [savedProposalWastePercent, setSavedProposalWastePercent] = useState<number | null>(null)
  // An existing quote's own squares (proposals.measured_squares): they win over any measurement (lib/proposals/builder-squares.ts).
  const [savedProposalSquares, setSavedProposalSquares] = useState<number | null>(null)
  // A newer completed measurement on the deal than the quote's own drawing: offered, used only when the rep taps it.
  const [newerMeasurement, setNewerMeasurement] = useState<any>(null)
  const [chosenMeasurementId, setChosenMeasurementId] = useState<string | null>(null)
  const [quantityModalItem, setQuantityModalItem] = useState<PricebookItem | null>(null)
  /**
   * Draft text backing the quantity box. Held as a string so a rep can clear the field
   * and type a full number (e.g. 1240 sq ft of siding) — clamping to the minimum on
   * every keystroke made the box impossible to type into.
   */
  const [quantityModalRaw, setQuantityModalRaw] = useState<string>('1')
  const quantityModalValue = previewNumber(quantityModalRaw, 0)
  /** Same idea for the per-line quantity boxes, keyed by line item id. */
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({})
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({})
  /** Square feet the rep typed or measured for the item in the quantity box (items that say how much one unit covers: sod pallets). */
  const [quantityModalSqft, setQuantityModalSqft] = useState<number | null>(null)
  const [quantityModalSqftRaw, setQuantityModalSqftRaw] = useState('')
  const [quantityModalSqftOpen, setQuantityModalSqftOpen] = useState(false)
  const [quantityModalYard, setQuantityModalYard] = useState<{ state: 'idle' | 'loading' | 'none' | 'off' | 'error' }>({ state: 'idle' })
  /** Every item the rep may pick, by id: the one price rule (quantity breaks, small order) reads item fields from here. */
  const itemsById = useMemo(() => {
    const m = new Map<string, PricebookItem>()
    for (const i of [...pricebookItems, ...adders]) m.set(i.id, i)
    return m
  }, [pricebookItems, adders])
  /** True when this line sits at its item's list price for its quantity, so the server may re-price it from the price book (never a typed price). */
  const follows = (li: LineItem): boolean => {
    const it = li.pricebook_item_id ? itemsById.get(li.pricebook_item_id) : undefined
    if (!it || li.auto_kind || readQuantityBreaks(it.quantity_breaks).length === 0 || readPriceOptions(it.price_options).length > 0) return false
    const r = resolveLinePrice({ item: it, qty: li.quantity })
    return r.ok && r.line.unitPrice === Number(li.unit_price)
  }
  /** The automatic small-order lines this quote owes (1-9 pallets: one charge). Derived from the lines, kept in `lineItems` so every total, list and review sees them; the server rebuilds them on save. */
  useEffect(() => {
    const overrides = Object.fromEntries(Object.entries(chargeEdits).filter((e): e is [string, { price: number; reason: string }] => e[1] !== null))
    const want = smallOrderCharges(lineItems, itemsById, overrides).map((c) => ({ ...smallOrderQuoteLine(c), small_order_item_id: c.itemId, price_reason: c.reason ?? '' }))
    // A charge that is no longer owed (more quantity, an unticked option) takes its edit with it: the edit goes back to the price book's amount
    // (sent as null so the saved quote forgets it too).
    const owed = new Set(want.map((w) => w.small_order_item_id))
    if (itemsById.size > 0 && lineItems.some((l) => !l.auto_kind) && Object.entries(chargeEdits).some(([id, e]) => e !== null && !owed.has(id))) {
      setChargeEdits((prev) => Object.fromEntries(Object.entries(prev).map(([id, e]) => [id, e !== null && !owed.has(id) ? null : e])))
      return
    }
    const have = lineItems.filter((l) => l.auto_kind === 'small_order')
    const same = want.length === have.length && want.every((w, i) => w.name === have[i].name && w.unit_price === have[i].unit_price && w.taxable === (have[i].taxable ?? null) && w.small_order_item_id === have[i].small_order_item_id && w.price_reason === (have[i].price_reason ?? ''))
    if (same) return
    setLineItems((prev) => [
      ...prev.filter((l) => l.auto_kind !== 'small_order'),
      ...want.map((w) => ({ ...w, id: crypto.randomUUID() })),
    ])
  }, [lineItems, itemsById, chargeEdits])
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null)
  const [resolvedOpportunityId, setResolvedOpportunityId] = useState<string | null>(null)
  /** The quote's updated_at when this page loaded it; sent with every save so a changed quote is refused, not overwritten. */
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | null>(null)
  const [financingProgramsList, setFinancingProgramsList] = useState<FinancingProgramOption[]>([])
  const [financingEstimate, setFinancingEstimate] = useState<{
    monthly_payment: number
    financed_contract_total: number
  } | null>(null)

  // Tracks whether cap line items have been auto-injected for this session.
  // Prevents re-adding if the estimator deletes one, and avoids duplication on re-renders.
  const capLineItemsInjectedRef = useRef(false)

  const effectiveOpportunityId = opportunityId || resolvedOpportunityId
  // Simple quote: a NEW quote starts titled with the company's word ("Quote"), not the roofing default.
  useEffect(() => {
    if (simple && !loading && !editingProposalId) setForm((prev) => (prev.title === ROOFING_PROPOSAL_TITLE ? { ...prev, title: pw } : prev))
  }, [simple, loading, editingProposalId, pw])

  useEffect(() => {
    loadData()
  }, [opportunityId, measurementId, proposalIdParam])

  const loadData = async () => {
    try {
      // Build query params
      const params = new URLSearchParams()
      if (opportunityId) params.set('opportunity_id', opportunityId)
      if (measurementId) params.set('measurement_id', measurementId)
      if (proposalIdParam) params.set('proposal_id', proposalIdParam)
      // Only a package-card start asks the server for a default plan start date (it reads the company time zone for that).
      if (!proposalIdParam && searchParams.get('plan_template')) params.set('plan_template', searchParams.get('plan_template') as string)

      const response = await fetch(`/api/proposals/builder?${params.toString()}`)
      
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        router.push('/dashboard')
        return
      }

      const data = await response.json()
      
      setUserRole(data.role)
      const companyTax: SalesTaxSettings | null = data.salesTax ?? null
      setSalesTax(companyTax)
      setCustomerTaxExempt(data.customerTaxExempt === true)
      const savedTaxLines = data.existingProposal ? readStoredTaxLines(data.existingProposal.proposal?.tax_lines) : null
      const initialTax = initialQuoteTaxRateIds({
        settings: companyTax,
        existing: !!data.existingProposal,
        savedTaxLines,
        savedExempt: data.existingProposal?.proposal?.tax_exempt === true,
        customerExempt: data.customerTaxExempt === true,
      })
      if (initialTax.exemptionLifted) {
        toast('This customer is no longer tax exempt — the company’s sales tax rates were added. Check them before saving.')
      }
      setTaxRateIds(initialTax.ids)
      setSavedQuote(data.existingProposal ? { taxLines: savedTaxLines, total: Number(data.existingProposal.proposal?.total) || 0, sent: quoteWasSent(data.existingProposal.proposal), liveLink: data.existingProposal.liveLink === true, taxRate: Number(data.existingProposal.proposal?.tax_rate) || 0 } : null)
      setPricebookItems(data.pricebookItems || [])
      setAdders(data.adders || [])
      setPriceLists(data.priceLists || [])
      setPlanTemplates(data.servicePlanTemplates || [])
      // "Quote" on a package card (Settings → Packages) arrives with ?plan_template=<id>: a NEW quote starts with that plan / package already ON it
      // as a recurring line (shown from step 1), starting on the server's default date (the rep can change it). Only a plan the builder itself
      // offers counts (a junk or another company's id is simply not in `servicePlanTemplates`); a plan with no price or start date is left to the picker below.
      setPlanStartDefaults({ startDefault: data.planStartDefault ?? null, packageStartDefault: data.packageStartDefault ?? null })
      const start = startingPlan({ wanted: searchParams.get('plan_template'), proposalId: proposalIdParam, offered: data.servicePlanTemplates || [], startDefault: data.planStartDefault, packageStartDefault: data.packageStartDefault })
      if (start?.kind === 'line') setRecurringLines((prev) => withStartingLine(prev, start, crypto.randomUUID()) as LineItem[])
      else if (start) {
        // a plan with no price or start date yet: put it on the quote at $0 so the rep types the price on its line card
        const t = (data.servicePlanTemplates || []).find((x: { id: string }) => x.id === start.templateId)
        if (t) setRecurringLines((prev) => (prev.some((l) => l.service_plan_template_id === t.id) ? prev : withOnlyPackage(prev, (id) => (data.servicePlanTemplates || []).some((x: { id: string; package?: unknown }) => x.id === id && x.package), packageQuoteLine(t, Number(start.price) || (t.defaultPrice != null && t.defaultPrice > 0 ? t.defaultPrice : 0), start.start, crypto.randomUUID()) as LineItem)))
      }
      setPriceListId(data.priceListId ?? null)
      setRoofingTypes(data.roofingTypes || [])
      setFinancingProgramsList(data.financingPrograms || [])
      setQuoteMargin(data.quoteMargin ?? null)
      setQuoteExtras(data.quoteExtras ?? null)
      setUiTone(data.uiTone === 'themed' ? 'themed' : 'plain')
      setShowLinePrices(data.showLinePrices === true)
      // A new quote starts in the company's color; an existing one keeps the color it was saved with (set below with its other fields).
      setQuoteColors([data.quoteColor, data.existingProposal?.proposal?.accent_color].filter(Boolean).map((c: string) => c.toLowerCase()))
      setForm((prev) => ({ ...prev, accent_color: data.quoteColor || '' }))
      
      // Set default roofing type (but don't auto-populate line items - user should select in step 3)
      if (data.roofingTypes?.length && !gutterOnly) {
        const defaultType = data.roofingTypes.find((t: RoofingType) => t.is_default) || data.roofingTypes[0]
        setSelectedRoofingType(defaultType)
        setForm(prev => ({ ...prev, roofing_type_id: defaultType.id }))
        console.log('Default roofing type loaded:', defaultType.name, 'price_per_square:', defaultType.price_per_square)
      }

      // Apply opportunity data (skip overwriting customer when loading an existing proposal for edit)
      if (data.opportunity && !data.existingProposal) {
        setForm(prev => ({
          ...prev,
          ...quoteCustomerFromOpportunity(data.opportunity, { name: urlCustomerName, address: urlCustomerAddress }),
        }))
      } else if (urlCustomerName || urlCustomerAddress) {
        setForm(prev => ({
          ...prev,
          customer_name: urlCustomerName || prev.customer_name,
          customer_address: urlCustomerAddress || prev.customer_address,
        }))
      }

      setNewerMeasurement(data.existingProposal ? data.newerMeasurement ?? null : null)
      // Apply measurement data (do not auto-fill line items when editing an existing proposal)
      if (data.measurement && !gutterOnly) {
        setMeasurementData(data.measurement)
        const measurementQuoteReady = data.measurement.raw_data?.quote_ready === true || data.measurement.status === 'completed'

        if (typeof data.measurement.suggested_waste_percent === 'number') {
          const suggested = Number(data.measurement.suggested_waste_percent)
          if (Number.isFinite(suggested) && suggested > 0) {
            setWastePercent(toHalfPercent(suggested))
            setSavedProposalWastePercent(null)
          }
        }
        
        if (data.measurement.address_text) {
          setForm(prev => ({
            ...prev,
            customer_address: prev.customer_address || data.measurement.address_text,
          }))
        }

        if (!data.existingProposal && measurementQuoteReady) {
          const base =
            data.measurement.total_squares || parseFloat(urlSquares || '0')
          // same waste the builder state uses (suggested, half-percent rounded, else the default)
          const suggestedPct = Number(data.measurement.suggested_waste_percent || 0)
          const wastePct = suggestedPct > 0 ? toHalfPercent(suggestedPct) : DEFAULT_NEW_QUOTE_WASTE_PERCENT
          const orderSquares =
            base > 0 && wastePct > 0 ? base * (1 + wastePct / 100) : base
          if (orderSquares > 0) {
            setAutoFill({ items: data.pricebookItems || [], squares: orderSquares })
          }
        }
      } else if (urlSquares && !data.existingProposal) {
        const squares = parseFloat(urlSquares)
        if (squares > 0) {
          setAutoFill({ items: data.pricebookItems || [], squares })
        }
      }

      if (data.existingProposal) {
        const p = data.existingProposal.proposal as Record<string, unknown>
        setEditingProposalId(String(p.id))
        setChargeEdits(Object.fromEntries(Object.entries(overridesOf(readFrozenSmallOrderRules(p.small_order_rules))).map(([id, o]) => [id, { price: o.price, reason: o.reason ?? '' }])))
        setLoadedUpdatedAt(typeof p.updated_at === 'string' ? p.updated_at : null)
        if (data.opportunityIdFromProposal) {
          setResolvedOpportunityId(String(data.opportunityIdFromProposal))
        }
        setForm({
          customer_name: String(p.customer_name || ''),
          customer_email: String(p.customer_email || ''),
          customer_phone: String(p.customer_phone || ''),
          customer_address: String(p.customer_address || ''),
          title: String(p.title || roofingOr(orgProfile, ROOFING_PROPOSAL_TITLE, pw)),
          scope_of_work: String(p.scope_of_work || ''),
          materials_description: String(p.materials_description || ''),
          warranty_info: String(p.warranty_info || ''),
          discount_amount: Number(p.discount_amount) || 0,
          discount_percent: Number(p.discount_percent) || 0,
          // No stored rate: the old default, except for a company with sales tax off (no tax, and no box to see it in).
          tax_rate: p.tax_rate == null || p.tax_rate === '' ? (data.salesTax?.enabled === false ? 0 : LEGACY_MANUAL_DEFAULT_PERCENT) : Number(p.tax_rate) || 0,
          financing_available: Boolean(p.financing_available),
          financing_program_id: p.financing_program_id ? String(p.financing_program_id) : null,
          financing_term_months: Number(p.financing_term_months) || 60,
          financing_rate: Number(p.financing_rate) || 9.99,
          accent_color: String(p.accent_color || data.quoteColor || ''),
          roofing_type_id: null,
        })
        setSavedProposalSquares(p.measured_squares == null ? null : Number(p.measured_squares))
        // Saved with "No roof on this quote": it has no squares although the deal does. Its waste stays the new-quote one, for a type tapped later.
        const savedNoRoof = quoteSavedWithoutRoof(p, data.existingProposal.lineItems || []) && builderBaseSquares({ savedMeasuredSquares: null, measurementSquares: data.measurement?.total_squares, urlSquares }) > 0 && data.roofingTypes?.length > 0
        setNoRoof(savedNoRoof)
        setOpenedNoRoof(savedNoRoof)
        if (savedNoRoof) setSelectedRoofingType(null)
        const normalizedWaste = savedProposalWaste({
          soldWastePercent: p.sold_waste_percent,
          soldSquares: p.sold_squares,
          measuredSquares: p.measured_squares,
        })
        if (!savedNoRoof) {
          setWastePercent(normalizedWaste)
          setSavedProposalWastePercent(normalizedWaste)
        }
        const mapped: LineItem[] = (data.existingProposal.lineItems || []).map((row: Record<string, unknown>) => ({
          id: String(row.id ?? crypto.randomUUID()),
          pricebook_item_id: (row.pricebook_item_id as string) || null,
          category: String(row.category ?? ''),
          name: String(row.name ?? ''),
          description: String(row.description ?? ''),
          unit: String(row.unit ?? 'each'),
          quantity: Number(row.quantity) || 0,
          unit_price: Number(row.unit_price) || 0,
          line_total: Number(row.line_total) || 0,
          is_adder: Boolean(row.is_adder),
          show_to_customer: Boolean(row.show_to_customer ?? false),
          price_type: (row.price_type as LineItem['price_type']) ?? null,
          taxable: typeof row.taxable === 'boolean' ? row.taxable : null,
          is_optional: row.is_optional === true,
          optional_default_on: row.optional_default_on === true,
          price_option_key: typeof row.price_option_key === 'string' ? row.price_option_key : null,
          price_option_name: typeof row.price_option_name === 'string' ? row.price_option_name : null,
          price_option_price: row.price_option_price == null ? null : Number(row.price_option_price),
          auto_kind: row.auto_kind === 'small_order' ? 'small_order' : null,
          measured_sqft: row.measured_sqft == null ? null : Number(row.measured_sqft),
          price_reason: typeof row.price_reason === 'string' ? row.price_reason : '',
          service_plan_template_id: typeof row.service_plan_template_id === 'string' ? row.service_plan_template_id : null,
          plan_start_date: typeof row.plan_start_date === 'string' ? row.plan_start_date : null,
          plan_weekday: row.plan_weekday == null ? null : Number(row.plan_weekday),
        }))
        setLineItems(mapped.filter((li) => !li.service_plan_template_id))
        setRecurringLines(mapped.filter((li) => li.service_plan_template_id))
        setStep(4)
        setReached(6)
      } else {
        setEditingProposalId(null)
        setResolvedOpportunityId(null)
        setSavedProposalWastePercent(null)
        setSavedProposalSquares(null)
      }
    } catch (error) {
      console.error('Error loading builder data:', error)
      router.push('/dashboard')
    } finally {
      setLoading(false)
    }
  }

  // Where the roofing-type step is used, the chosen type is the ONE base price: nothing is added from the price book.
  // An effect, not part of loadData: the company's switches can arrive after the quote's data.
  useEffect(() => {
    if (loading || !autoFill || (squaresOn && roofingTypes.length > 0)) return
    setAutoFill(null)
    autoPopulateLineItems(autoFill.items, autoFill.squares)
  }, [loading, autoFill, squaresOn, roofingTypes])

  // Calculate base squares from measurement data
  const baseSquares = builderBaseSquares({ savedMeasuredSquares: savedProposalSquares, measurementSquares: measurementData?.total_squares, urlSquares })
  const measurementWasteCategory =
    measurementData?.raw_data?.waste_category ?? measurementData?.waste_category ?? 'N/A'
  const measuredSuggestedWaste = Number(measurementData?.suggested_waste_percent || 0)
  const effectiveWastePercent =
    savedProposalWastePercent != null
      ? toHalfPercent(savedProposalWastePercent)
      : toHalfPercent(wastePercent)

  /** "No roof" counts only where the roofing-type step (its button) is used. */
  const withoutRoof = noRoof && squaresOn && roofingTypes.length > 0

  // Calculate waste squares and total squares
  const wasteSquares = baseSquares * (effectiveWastePercent / 100)
  const totalSquaresWithWaste = baseSquares + wasteSquares
  const bannerSquares = bannerSquaresDisplay(baseSquares, effectiveWastePercent, savedProposalWastePercent != null || wasteStepSeen)
  const staleSquareLines = findStaleSquareLines(lineItems, totalSquaresWithWaste)
  // Advisory: selling far more than was measured usually means part of the roof is not in the measurement.
  const soldOver = squaresOn && !withoutRoof && !gutterOnly && roofingOr(orgProfile, true, false)
    ? soldOverMeasured({ measuredSquares: measurementData || savedProposalSquares != null ? baseSquares : null, wastePercent: effectiveWastePercent, lines: lineItems })
    : null
  const rawBundleCount = totalSquaresWithWaste * BUNDLES_PER_SQUARE
  const roundedBundles = Math.ceil(rawBundleCount)
  const bundleRoundedSquares = roundedBundles / BUNDLES_PER_SQUARE
  const recommendedOrderSquares = Math.ceil(bundleRoundedSquares)

  // Cap shingle quantities — ordered separately from field shingles
  const ridgesLf = Number(measurementData?.ridges_lf || 0)
  const hipsLf = Number(measurementData?.hips_lf || 0)
  const capOrder = ridgeHipCapOrderSummary({ ridges_lf: ridgesLf, hips_lf: hipsLf })
  const ridgeCapBundles = ridgesLf > 0 ? Math.ceil(ridgesLf / RIDGE_CAP_LF_PER_BUNDLE) : 0
  const hipCapBundles = hipsLf > 0 ? Math.ceil(hipsLf / HIP_CAP_LF_PER_BUNDLE) : 0
  const totalCapBundles = ridgeCapBundles + hipCapBundles
  const hasCapData = ridgesLf > 0 || hipsLf > 0

  const buildRoofingLineItem = useCallback((type: RoofingType): LineItem => {
    const quantity = totalSquaresWithWaste
    const lineTotal = quantity * (type.price_per_square || 0)

    return {
      id: `roofing-${type.id}`,
      pricebook_item_id: null,
      category: ROOFING_CATEGORY,
      name: `${type.name} Installation`,
      description: `${baseSquares.toFixed(2)} sq + ${effectiveWastePercent}% waste = ${quantity.toFixed(2)} sq (order rec: ${recommendedOrderSquares} sq)`,
      unit: 'square',
      quantity,
      unit_price: type.price_per_square || 0,
      line_total: lineTotal,
      is_adder: false,
    }
  }, [baseSquares, effectiveWastePercent, recommendedOrderSquares, totalSquaresWithWaste])

  useEffect(() => {
    if (!selectedRoofingType || totalSquaresWithWaste <= 0) return

    const lineItemId = `roofing-${selectedRoofingType.id}`
    const nextRoofingItem = buildRoofingLineItem(selectedRoofingType)

    setLineItems(prev => {
      const existing = prev.find(item => item.id === lineItemId)
      if (!existing) return prev

      if (
        existing.quantity === nextRoofingItem.quantity &&
        existing.unit_price === nextRoofingItem.unit_price &&
        existing.line_total === nextRoofingItem.line_total &&
        existing.description === nextRoofingItem.description
      ) {
        return prev
      }

      return prev.map(item => (item.id === lineItemId ? { ...item, ...nextRoofingItem } : item))
    })
  }, [
    buildRoofingLineItem,
    recommendedOrderSquares,
    selectedRoofingType,
    totalSquaresWithWaste,
  ])

  // Auto-inject ridge cap and hip cap line items once when measurement data first loads.
  // Uses stable IDs so duplicates are never created. Runs once per builder session.
  useEffect(() => {
    if (capLineItemsInjectedRef.current) return
    if (!measurementData) return
    if (!hasCapData || withoutRoof) return

    capLineItemsInjectedRef.current = true

    setLineItems(prev => {
      const isRidgeCap = (i: { id: string; name?: string; category?: string; is_adder?: boolean }) =>
        i.id === 'ridge-cap-auto' || (i.name === RIDGE_CAP_LINE_NAME && !i.is_adder)
      const isHipCap = (i: { id: string; name?: string; category?: string; is_adder?: boolean }) =>
        i.id === 'hip-cap-auto' || (i.name === HIP_CAP_LINE_NAME && !i.is_adder)
      const hasRidge = prev.some(isRidgeCap)
      const hasHip = prev.some(isHipCap)
      if (hasRidge && hasHip) return prev

      const next = [...prev]
      if (!hasRidge && ridgesLf > 0 && capOrder && capOrder.ridgeCapSq > 0) {
        next.push({
          id: 'ridge-cap-auto',
          pricebook_item_id: null,
          category: ROOFING_CATEGORY,
          name: RIDGE_CAP_LINE_NAME,
          description: capLineDescription(capOrder.ridgeCapSq, ridgesLf, RIDGE_CAP_LF_PER_BUNDLE),
          unit: 'square',
          quantity: capOrder.ridgeCapSq,
          unit_price: 0,
          line_total: 0,
          is_adder: false,
        })
      }
      if (!hasHip && hipsLf > 0 && capOrder && capOrder.hipCapSq > 0) {
        next.push({
          id: 'hip-cap-auto',
          pricebook_item_id: null,
          category: ROOFING_CATEGORY,
          name: HIP_CAP_LINE_NAME,
          description: capLineDescription(capOrder.hipCapSq, hipsLf, HIP_CAP_LF_PER_BUNDLE),
          unit: 'square',
          quantity: capOrder.hipCapSq,
          unit_price: 0,
          line_total: 0,
          is_adder: false,
        })
      }
      return next
    })
  }, [measurementData, hasCapData, withoutRoof, ridgesLf, hipsLf, ridgeCapBundles, hipCapBundles, capOrder])

  useEffect(() => {
    if (!baseSquares) return
    // Temporary debug output per roof for ordering audits.
    console.log('[RoofOrderDebug]', {
      measuredSquaresBeforeWaste: Number(baseSquares.toFixed(2)),
      userWastePercent: wastePercent,
      measuredSuggestedWastePercent: measuredSuggestedWaste || null,
      effectiveWastePercent,
      wasteReason: 'User selected waste',
      complexityTier: measurementWasteCategory,
      finalOrderSquaresRaw: Number(totalSquaresWithWaste.toFixed(3)),
      bundleRounding: {
        bundlesPerSquare: BUNDLES_PER_SQUARE,
        rawBundles: Number(rawBundleCount.toFixed(3)),
        roundedBundles,
        squaresFromBundleRounding: Number(bundleRoundedSquares.toFixed(3)),
      },
      recommendedOrderSquares,
      pitch: measurementData?.predominant_pitch || null,
      valleysLf: Number(measurementData?.valleys_lf || 0),
      ridgesLf: Number(measurementData?.ridges_lf || 0),
      sectionCount: Number(measurementData?.facet_count || 0),
    })
  }, [
    baseSquares,
    bundleRoundedSquares,
    effectiveWastePercent,
    measurementData?.facet_count,
    measurementData?.predominant_pitch,
    measurementData?.ridges_lf,
    measurementData?.valleys_lf,
    measurementWasteCategory,
    measuredSuggestedWaste,
    rawBundleCount,
    recommendedOrderSquares,
    roundedBundles,
    totalSquaresWithWaste,
    wastePercent,
  ])

  const unitLower = (u?: string) => (u || '').trim().toLowerCase()
  const isPerSqftUnit = (u?: string) => !!u && getUnitLabel(u) === 'sq ft'

  // Convert quantity based on unit type
  // 1 square = 100 sq ft
  const convertQuantityForUnit = (squares: number, unit: string): number => {
    const u = unitLower(unit)

    // Manual sq ft (e.g. siding) — never from roof squares; use 1 until user enters quantity
    if (u === 'per_sqft') {
      return 1
    }

    if (u === 'sqft' || u === 'sq ft' || u === 'sf') {
      // Convert squares to square feet (1 square = 100 sq ft)
      return squares * 100
    }
    if (u === 'square' || u === 'sq' || u === 'squares') {
      return squares
    }
    // For "each", "job", "per job" - these are fixed quantity items, default to 1
    if (u === 'each' || u === 'job' || u === 'per job') {
      return 1
    }
    // For linear foot, we don't have that measurement, default to 1
    if (u === 'lf' || u === 'linear foot' || u === 'linear feet') {
      return 1
    }
    // For other unknown units, default to 1 (safer than using squares)
    return 1
  }

  const autoPopulateLineItems = (items: PricebookItem[], squares: number) => {
    // Find main roofing product (usually priced per square)
    const roofingItems = items.filter(item => 
      item.category?.toLowerCase().includes('roofing') || 
      item.category?.toLowerCase().includes('shingle') ||
      item.unit?.toLowerCase() === 'square' ||
      item.unit?.toLowerCase() === 'sq'
    )

    const newLineItems: LineItem[] = []

    // Add main roofing product
    if (roofingItems.length > 0) {
      const mainProduct = roofingItems[0]
      const quantity = convertQuantityForUnit(squares, mainProduct.unit)
      newLineItems.push({
        id: crypto.randomUUID(),
        pricebook_item_id: mainProduct.id,
        category: mainProduct.category,
        name: mainProduct.name,
        description: '',
        unit: mainProduct.unit,
        quantity,
        unit_price: mainProduct.unit_price,
        line_total: mainProduct.unit_price * quantity,
        is_adder: false,
      })
    }

    // Add labor if available
    const laborItems = items.filter(item => 
      item.category?.toLowerCase().includes('labor') ||
      item.name?.toLowerCase().includes('labor') ||
      item.name?.toLowerCase().includes('installation')
    )

    // One item can match both searches ("Roofing Installation"): it is one line, never two.
    if (laborItems.length > 0 && laborItems[0].id !== newLineItems[0]?.pricebook_item_id) {
      const laborItem = laborItems[0]
      const quantity = convertQuantityForUnit(squares, laborItem.unit)
      newLineItems.push({
        id: crypto.randomUUID(),
        pricebook_item_id: laborItem.id,
        category: laborItem.category,
        name: laborItem.name,
        description: '',
        unit: laborItem.unit,
        quantity,
        unit_price: laborItem.unit_price,
        line_total: laborItem.unit_price * quantity,
        is_adder: false,
      })
    }

    if (newLineItems.length > 0) {
      setLineItems(prev => [...newLineItems, ...prev])
    }
  }

  // Check if an item needs quantity input (for "each", "sheet", "bundle", "linear foot", per-sq-ft type items)
  const needsQuantityInput = unitNeedsQuantity

  /** What the measured roof makes the quantity of an item. Per-square lines use the sold squares shown in step 2 (waste included), same as the base price. */
  const roofQuantity = (item: PricebookItem) => convertQuantityForUnit(isPerSquareUnit(item.unit) ? totalSquaresWithWaste : baseSquares, item.unit)
  /** What a new line of this item starts at: 100 for square feet someone measures, 1 for the rest; null = worked out from the roof. */
  const startQuantity = (item: PricebookItem) => (!needsQuantityInput(item.unit) && baseSquares > 0 ? null : isPerSqftUnit(item.unit) ? 100 : 1)

  /** Set the modal quantity from a button/stepper. */
  const setQuantityModalNumber = (value: number) => {
    setQuantityModalRaw(formatNumericDraft(value))
  }

  /** The rep picked another price list: reload only the items on offer. Lines already on the quote keep their prices. */
  const switchPriceList = async (id: string) => {
    if (!id || id === priceListId) return
    try {
      const params = new URLSearchParams({ items_for_list: id })
      if (effectiveOpportunityId) params.set('opportunity_id', effectiveOpportunityId)
      const response = await fetch(`/api/proposals/builder?${params.toString()}`)
      if (!response.ok) throw new Error('load failed')
      const data = await response.json()
      setPricebookItems(data.pricebookItems || [])
      setAdders(data.adders || [])
      setPriceListId(data.priceListId ?? id)
      if (lineItems.length > 0) toast('Lines already on this quote keep their prices.')
    } catch {
      toast.error('Could not switch price list. Try again.')
    }
  }

  /** The unit price a new line starts at: the item's own price, or the tapped size option's (lib/price-list.ts). */
  const priceForItem = (item: PricebookItem, optionKey?: string | null, qty?: number): number => {
    const r = resolveLinePrice({ item, optionKey: optionKey ?? null, qty, manualPrice: readPriceOptions(item.price_options).length && !optionKey ? item.unit_price : null })
    return r.ok ? r.line.unitPrice : Number(item.unit_price) || 0
  }

  /** The quantity box for one item (size options, sq ft coverage, how many). */
  const openQuantityBox = (item: PricebookItem) => {
    setQuantityModalOption(null)
    setQuantityModalSqft(null)
    setQuantityModalSqftRaw('')
    setQuantityModalSqftOpen(false)
    setQuantityModalYard({ state: 'idle' })
    setQuantityModalWasteRaw(quoteExtras?.sodWastePercent != null ? String(quoteExtras.sodWastePercent) : '')
    setQuantityModalItem(item)
    setQuantityModalNumber(isPerSqftUnit(item.unit) ? 100 : 1)
  }

  /** Calculator layout: set the quantity of an item's plain line (no size option, not automatic); 0 removes it. Same line functions as every other tap. */
  const setItemQuantity = (item: PricebookItem, qty: number) => {
    const line = lineItems.find((l) => l.pricebook_item_id === item.id && !l.price_option_key && !l.auto_kind)
    if (qty <= 0) { if (line) removeLineItem(line.id); return }
    if (line) updateLineItem(line.id, 'quantity', qty)
    else addLineItem(item, qty)
  }

  /** Said after a tap in the price list, where the table with the new line may be off the screen. */
  const sayAdded = (name: string, amount: number | null) => {
    const text = `Added: ${name}${amount === null ? '' : `, ${formatMoney(amount)}`}`
    toast(text)
    setAddedNote(text)
  }

  const addLineItem = (item: PricebookItem, quantity?: number, tapped = false) => {
    // An item with size options always asks (which size, and how many); so does an "each" type item with no quantity.
    if ((needsQuantityInput(item.unit) || readPriceOptions(item.price_options).length > 0) && !quantity) {
      openQuantityBox(item)
      return
    }

    const calculatedQuantity = quantity || (startQuantity(item) ?? roofQuantity(item))

    const isPercentage = item.price_type === 'percentage' || item.unit === 'percent'
    const unitPrice = priceForItem(item, null, isPercentage ? undefined : calculatedQuantity)
    const newItem: LineItem = {
      id: crypto.randomUUID(),
      pricebook_item_id: item.id,
      category: item.category,
      name: item.name,
      description: item.description ?? '',
      unit: item.unit,
      quantity: isPercentage ? 1 : calculatedQuantity,
      unit_price: unitPrice,
      line_total: isPercentage ? 0 : unitPrice * calculatedQuantity, // Percentage items calculated later
      is_adder: item.is_adder,
      show_to_customer: item.show_to_customer ?? false,
      price_type: item.price_type,
      taxable: typeof item.is_taxable === 'boolean' ? item.is_taxable : null,
    }
    if (tapped) sayAdded(newItem.name, isPercentage ? null : newItem.line_total)
    setLineItems(prev => [...prev, newItem])
  }

  const confirmQuantityAndAdd = () => {
    if (!quantityModalItem) return

    // Coerce the draft on save so a cleared field never commits a stale value.
    const qty = typedQuantity(parseDraftFloat(quantityModalRaw)) || 1

    // Size options: one must be tapped; the line keeps its name and price.
    const priced = resolveLinePrice({ item: quantityModalItem, optionKey: quantityModalOption, qty })
    if (!priced.ok) {
      toast.error('Tap a size first')
      return
    }
    const newItem: LineItem = {
      id: crypto.randomUUID(),
      pricebook_item_id: quantityModalItem.id,
      category: quantityModalItem.category,
      name: lineNameWithOption(quantityModalItem.name, priced.line.optionName),
      description: quantityModalItem.description ?? '',
      unit: quantityModalItem.unit,
      quantity: qty,
      unit_price: priced.line.unitPrice,
      line_total: priced.line.unitPrice * qty,
      price_option_key: priced.line.optionKey,
      price_option_name: priced.line.optionName,
      price_option_price: priced.line.optionPrice,
      ...(quantityModalSqft && quantityModalSqft > 0 && unitsForArea(quantityModalSqft, quantityModalItem.coverage_sqft, modalWaste) === qty ? { measured_sqft: quantityModalSqft, ...(modalWaste > 0 ? { waste_percent: modalWaste } : {}) } : {}),
      is_adder: quantityModalItem.is_adder,
      show_to_customer: quantityModalItem.show_to_customer ?? false,
      price_type: quantityModalItem.price_type,
      taxable: typeof quantityModalItem.is_taxable === 'boolean' ? quantityModalItem.is_taxable : null,
    }
    sayAdded(newItem.name, newItem.line_total)
    setLineItems(prev => [...prev, newItem])
    setQuantityModalItem(null)
    setQuantityModalOption(null)
    setQuantityModalSqft(null)
    setQuantityModalNumber(1)
  }

  const updateLineItem = (id: string, field: string, typed: any) => {
    setLineItems(prev => prev.map(item => {
      if (item.id !== id || item.auto_kind) return item // an automatic charge is never edited by hand
      const value = field === 'quantity' ? typedQuantity(typed) : typed
      const updated = { ...item, [field]: value }
      if (field === 'quantity') {
        // A line that sits at its item's list price follows the quantity breaks (10+ pallets $195); a typed price stays.
        const priceItem = item.pricebook_item_id ? itemsById.get(item.pricebook_item_id) : undefined
        if (priceItem && readQuantityBreaks(priceItem.quantity_breaks).length > 0) {
          const wasList = resolveLinePrice({ item: priceItem, qty: item.quantity })
          const nowList = resolveLinePrice({ item: priceItem, qty: Number(value) })
          if (wasList.ok && nowList.ok && Number(item.unit_price) === wasList.line.unitPrice) updated.unit_price = nowList.line.unitPrice
        }
        // A quantity typed by hand no longer matches the area it was worked out from.
        if (item.measured_sqft && item.pricebook_item_id) {
          const per = Number(itemsById.get(item.pricebook_item_id)?.coverage_sqft)
          if (unitsForArea(item.measured_sqft, per, item.waste_percent ?? 0) !== Number(value)) { updated.measured_sqft = null; updated.waste_percent = null }
        }
      }
      if (field === 'quantity' || field === 'unit_price') {
        updated.line_total = updated.quantity * updated.unit_price
      }
      return updated
    }))
  }

  /** Coerce a line's quantity draft on blur and drop the draft so it re-follows state. */
  const commitQuantityDraft = (item: LineItem, min: number) => {
    const raw = quantityDrafts[item.id]
    if (raw === undefined) return
    const parsed = parseDraftFloat(raw, { fallback: min === 0 ? 0 : 1 }) ?? min
    updateLineItem(item.id, 'quantity', Math.max(min, parsed))
    setQuantityDrafts(prev => {
      const next = { ...prev }
      delete next[item.id]
      return next
    })
  }

  /** Taxable / Optional switches for one one-time line, shown on the line's own row (an automatic charge has none). */
  const lineSwitches = (item: LineItem) => {
    if (item.auto_kind) return null
    const showTax = taxRateIds !== null && salesTax?.enabled && !customerTaxExempt
    if (!showTax && !orgFeatures.quoteApproval) return null
    return (
      <div className="flex flex-wrap items-center gap-x-4 text-ui-sm text-ink">
        {showTax && (
          <label className="flex min-h-tap items-center gap-2 sm:min-h-6">
            <input type="checkbox" className="h-5 w-5 sm:h-4 sm:w-4" checked={item.taxable !== false} onChange={(e) => setLineItems(prev => prev.map(li => (li.id === item.id ? { ...li, taxable: e.target.checked } : li)))} />
            <span>Taxable</span>
          </label>
        )}
        {orgFeatures.quoteApproval && (
          <>
            <label className="flex min-h-tap items-center gap-2 sm:min-h-6" title="The customer sees a checkbox for this on their quote.">
              <input type="checkbox" className="h-5 w-5 sm:h-4 sm:w-4" checked={item.is_optional === true} onChange={(e) => setLineItems(prev => prev.map(li => (li.id === item.id ? { ...li, is_optional: e.target.checked, optional_default_on: e.target.checked ? li.optional_default_on === true : false } : li)))} />
              <span>Optional</span>
            </label>
            {item.is_optional ? (
              <label className="flex min-h-tap items-center gap-2 sm:min-h-6" title="Included unless the customer removes it.">
                <input type="checkbox" className="h-5 w-5 sm:h-4 sm:w-4" checked={item.optional_default_on === true} onChange={(e) => setLineItems(prev => prev.map(li => (li.id === item.id ? { ...li, optional_default_on: e.target.checked } : li)))} />
                <span>Starts checked</span>
              </label>
            ) : null}
            {item.is_optional ? <p className="basis-full pb-1 sm:hidden">The customer sees a checkbox for this on their quote.</p> : null}
          </>
        )}
      </div>
    )
  }

  /** Move a line past its neighbor in the same list (the automatic charge has no place of its own). Order only: no price reads it. */
  const moveLine = (id: string, dir: -1 | 1, inList: (l: LineItem) => boolean) => setLineItems((prev) => {
    const from = prev.findIndex((l) => l.id === id)
    let to = from + dir
    while (to >= 0 && to < prev.length && (prev[to].auto_kind || !inList(prev[to]))) to += dir
    if (from < 0 || to < 0 || to >= prev.length) return prev
    const next = [...prev]
    ;[next[from], next[to]] = [next[to], next[from]]
    return next
  })

  /** Under a line's name: what it differs from the price book by, and the box to change it (price lock and the small-order charge only). */
  const priceNote = (item: LineItem) => {
    const isAuto = item.auto_kind === 'small_order'
    const isPercent = isPercentageItem(item)
    if (!isAuto && !(priceLock?.on && !isPercent && item.pricebook_item_id)) return null
    return (
      <div className="flex max-w-md flex-col">
      {isAuto && item.small_order_item_id ? (() => {
        const itemId = item.small_order_item_id
        const so = readSmallOrder(itemsById.get(itemId)?.small_order)
        if (!so) return null
        const differs = Math.round(item.unit_price * 100) !== Math.round(so.price * 100)
        const open = editingPriceId === `charge:${itemId}` || (priceLock?.on === true && differs && !(item.price_reason ?? '').trim())
        return (
          <div className="mt-1">
            <button type="button" onClick={() => setEditingPriceId(editingPriceId === `charge:${itemId}` ? null : `charge:${itemId}`)} className="min-h-tap text-left text-ui-sm font-medium text-ink underline sm:min-h-8">
              {differs ? `Price book ${formatMoney(so.price)} · changed` : 'Change amount'}
            </button>
            {open && (
              <div className="mt-1 flex flex-col gap-2 rounded-ui border border-gray-300 bg-gray-50 p-2">
                <label className="text-sm text-gray-800">
                  Charge for this quote (price book {formatMoney(so.price)})
                  <Input type="number" inputMode="decimal" min="0" step="0.01" className={cn('mt-1', NUMBER_BOX)} value={item.unit_price} onChange={(e) => setChargeEdits((prev) => ({ ...prev, [itemId]: { price: Math.max(0, Number(e.target.value) || 0), reason: prev[itemId]?.reason ?? '' } }))} />
                </label>
                {priceLock?.on && differs && (
                  <label className="text-sm text-gray-800">
                    Why is it different?
                    <Input type="text" maxLength={300} className="mt-1" value={item.price_reason ?? ''} onChange={(e) => setChargeEdits((prev) => ({ ...prev, [itemId]: { price: prev[itemId]?.price ?? so.price, reason: e.target.value } }))} />
                  </label>
                )}
                {differs && <button type="button" className="min-h-[44px] text-sm font-medium text-gray-800 underline" onClick={() => { setChargeEdits((prev) => ({ ...prev, [itemId]: null })); setEditingPriceId(null) }}>Use the price book amount</button>}
              </div>
            )}
          </div>
        )
      })() : null}
      {priceLock?.on && !isAuto && !isPercent && item.pricebook_item_id ? (() => {
        const pi = itemsById.get(item.pricebook_item_id)
        const lp = pi ? resolveLinePrice({ item: pi, optionKey: item.price_option_key ?? null, qty: item.quantity }) : null
        const list = lp && lp.ok ? lp.line.listPrice : null
        if (list === null) return null
        const differs = Math.round(item.unit_price * 100) !== Math.round(list * 100)
        return (
          <div className="mt-1">
            <button type="button" onClick={() => setEditingPriceId(editingPriceId === item.id ? null : item.id)} className="min-h-tap text-left text-ui-sm font-medium text-ink underline sm:min-h-8">
              {differs ? `Price book ${formatMoney(list)} · changed` : 'Change price'}
            </button>
            {(editingPriceId === item.id || (differs && !(item.price_reason ?? '').trim())) && (
              <div className="mt-1 flex flex-col gap-2 rounded-ui border border-gray-300 bg-gray-50 p-2">
                <label className="text-sm text-gray-800">
                  Price {perUnitPhrase(item.unit)} (price book {formatMoney(list)})
                  <Input type="number" inputMode="decimal" min="0" step="0.01" className={cn('mt-1', NUMBER_BOX)} value={item.unit_price || ''} onChange={(e) => updateLineItem(item.id, 'unit_price', Number(e.target.value) || 0)} />
                </label>
                {differs && (
                  <label className="text-sm text-gray-800">
                    Why is it different?
                    <Input type="text" maxLength={300} className="mt-1" value={item.price_reason ?? ''} onChange={(e) => updateLineItem(item.id, 'price_reason', e.target.value)} />
                  </label>
                )}
                {differs && <button type="button" className="min-h-[44px] text-sm font-medium text-gray-800 underline" onClick={() => { updateLineItem(item.id, 'unit_price', list); updateLineItem(item.id, 'price_reason', ''); setEditingPriceId(null) }}>Back to price book price</button>}
              </div>
            )}
          </div>
        )
      })() : null}
      </div>
    )
  }

  /** Quantities read to two decimals; the stored one keeps what it has until somebody types. */
  const shownQty = (n: number) => formatQty(Math.round(n * 100) / 100)
  /** The unit as its narrow column has room for. */
  const shortUnit = (unit: string) => (isPerSquareUnit(unit) ? rw('sq', getUnitLabel(unit)) : getUnitLabel(unit))
  /** The automatic ridge / hip cap lines the builder writes at $0 (ordering quantities, by their own name once saved). */
  const capKind = (l: LineItem) => (l.is_adder || l.pricebook_item_id ? null : l.id === 'ridge-cap-auto' || l.name === RIDGE_CAP_LINE_NAME ? 'ridge' : l.id === 'hip-cap-auto' || l.name === HIP_CAP_LINE_NAME ? 'hip' : null)
  /** The roof is one price (the roofing type's): with that line counted on the quote, its $0 caps are part of it, not missing a price. */
  const roofPriced = squaresOn && lineItems.some((l) => !l.is_adder && !capKind(l) && isCountedLine(l) && /roof|shingle/i.test(l.category) && isPerSquareUnit(l.unit) && Number(l.quantity) > 0 && Number(l.unit_price) > 0)
  const isIncluded = (l: LineItem) => roofPriced && capKind(l) !== null && !Number(l.unit_price)
  /** Which step's list a line shows on. An automatic charge goes where its item is, so each list adds up to what the total counts. */
  const onAddOns = (l: LineItem) => (l.auto_kind && l.small_order_item_id ? itemsById.get(l.small_order_item_id)?.is_adder === true : l.is_adder)
  /** What a list adds up to, over the lines the total counts (before tax and discount). Display only. */
  const listTotal = (label: string, inList: (l: LineItem) => boolean) => ({ label, value: formatMoney(lineItems.filter((l) => inList(l) && isCountedLine(l)).reduce((n, l) => n + shownLineCents(l, lineItems), 0) / 100) })
  /** One line of a list as the table draws it. `base` = the main lines of a roofing quote: every one has a quantity box, down to 0. */
  const lineRow = (item: LineItem, inList: (l: LineItem) => boolean, base = false): QuoteLineRow => {
    const isAuto = item.auto_kind === 'small_order'
    const isPercent = isPercentageItem(item)
    const amount = shownLineCents(item, lineItems) / 100
    /** A line typed on this quote (no price-book item): its rate is the rep's own, so it can be typed over. */
    const typedRate = simple && !base && !isAuto && !isPercent && !item.pricebook_item_id
    const taxShown = taxRateIds !== null && salesTax?.enabled && !customerTaxExempt
    const list = lineItems.filter((l) => !l.auto_kind && inList(l))
    const at = list.findIndex((l) => l.id === item.id)
    const boxed = !isAuto && (base || !isPercent)
    const min = base ? 0 : 0.01
    const stale = base && editingProposalId ? staleSquareLines.find(l => l.id === item.id) : undefined
    return {
      id: item.id,
      name: item.name,
      description: item.description,
      unit: isPercent || item.unit === 'percent' ? 'percent' : shortUnit(item.unit),
      rate: isPercent || item.unit === 'percent' ? `${item.unit_price}%` : formatUnitPrice(item.unit_price),
      amount: formatMoney(amount),
      zero: isIncluded(item) ? 'Included' : !Number(item.unit_price) ? 'No price' : null,
      option: item.is_optional ? (item.optional_default_on ? 'in' : 'out') : null,
      qtyText: isAuto ? 'Added automatically' : '',
      qty: boxed ? {
        value: quantityDrafts[item.id] ?? shownQty(item.quantity),
        min,
        step: base ? 0.1 : 'any',
        onChange: (raw) => {
          setQuantityDrafts(prev => ({ ...prev, [item.id]: raw }))
          const parsed = parseDraftFloat(raw)
          if (parsed !== null && (base || parsed > 0)) updateLineItem(item.id, 'quantity', parsed)
        },
        onBlur: () => commitQuantityDraft(item, min),
        ...(base ? {} : {
          onLess: () => updateLineItem(item.id, 'quantity', isPerSqftUnit(item.unit) ? Math.max(0.01, item.quantity - 10) : stepDown(item.unit, item.quantity)),
          onMore: () => updateLineItem(item.id, 'quantity', item.quantity + (isPerSqftUnit(item.unit) ? 10 : unitStep(item.unit))),
        }),
      } : undefined,
      note: (
        <>
          {base ? null : priceNote(item)}
          {stale && (
            <div className="my-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ui border border-amber-300 bg-amber-50 p-3" data-testid="stale-squares-warning">
              <p className="min-w-0 flex-1 text-ui-sm text-ink">
                This line is {stale.quantity} {rw('sq. The roof is now', 'units. The measured area is now')} {stale.soldSquares} {rw('sq (waste included).', 'units (waste included).')}
              </p>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setQuantityDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next })
                  updateLineItem(item.id, 'quantity', stale.soldSquares)
                }}
              >
                Update to {stale.soldSquares} sq
              </Button>
            </div>
          )}
        </>
      ),
      switches: lineSwitches(item),
      differs: [taxShown && item.taxable === false ? 'Not taxed' : '', item.is_optional ? 'Optional' : ''].filter(Boolean),
      rateBox: typedRate ? {
        value: rateDrafts[item.id] ?? priceText(Number(item.unit_price) || 0),
        onChange: (raw) => {
          setRateDrafts((prev) => ({ ...prev, [item.id]: raw }))
          const n = parseDraftFloat(raw)
          if (n !== null && n >= 0) updateLineItem(item.id, 'unit_price', n)
        },
        onBlur: () => setRateDrafts((prev) => { const next = { ...prev }; delete next[item.id]; return next }),
      } : undefined,
      ...(isAuto ? {} : {
        onUp: at > 0 ? () => moveLine(item.id, -1, inList) : undefined,
        onDown: at < list.length - 1 ? () => moveLine(item.id, 1, inList) : undefined,
        onRemove: () => removeLineItem(item.id),
      }),
    }
  }

  /** Scrolls just enough that `el` ends 16px above the fixed bar at the bottom, whatever the bar's height is now. */
  const keepClear = (el: HTMLElement) => {
    const top = barRef.current?.closest('.fixed')?.getBoundingClientRect().top ?? window.innerHeight
    const over = el.getBoundingClientRect().bottom + 16 - top
    if (over > 0) window.scrollBy({ top: over })
  }

  /** The table's add row: a price-list name adds that item exactly as a tap on it does; any other name is a typed line. */
  const addRow = (items: PricebookItem[], typed: boolean) => (
    <AddLineRow
      key={typed ? 'typed' : 'listed'}
      items={items}
      typed={typed}
      unitLabel={getUnitLabel}
      priceLabel={(item) => {
        const sizes = readPriceOptions(item.price_options)
        return item.unit === 'percent' || item.price_type === 'percentage' ? `${item.unit_price}% of total` : `${sizes.length > 0 ? 'from ' : ''}${formatUnitPrice(item.unit_price || 0)} ${perUnitPhrase(item.unit)}`
      }}
      startQty={startQuantity}
      autoQty={roofQuantity}
      keepInView={keepClear}
      fromList={step === 5 && listItems.length > 0 ? () => listRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }) : undefined}
      onPick={(item, qty) => {
        if (readPriceOptions(item.price_options).length > 0) { openQuantityBox(item); if (qty) setQuantityModalNumber(qty) }
        else addLineItem(item, qty ? typedQuantity(qty) : undefined)
      }}
      onType={(l) => {
        const qty = typedQuantity(l.qty)
        const price = Number(l.price)
        setLineItems((prev) => [...prev, { id: crypto.randomUUID(), pricebook_item_id: null, category: 'General', name: l.name.trim().slice(0, 200), description: '', unit: l.unit.trim() || 'each', quantity: qty, unit_price: price, line_total: Math.round(qty * price * 100) / 100, is_adder: false, show_to_customer: true, price_type: 'fixed', taxable: typedTaxable }])
      }}
    >
      {typed ? <>{chargesTax && <label className="flex min-h-tap items-center gap-2 text-ui-sm text-ink sm:min-h-8">
        <input type="checkbox" className="h-5 w-5 sm:h-4 sm:w-4" checked={typedTaxable} onChange={(e) => setTypedTaxable(e.target.checked)} />
        <span>Taxable</span>
      </label>}</> : null}
    </AddLineRow>
  )

  /** The Undos offered after removals; they go away with the step, so none can put a line back into a quote that has moved on. */
  const undoToasts = useRef<Array<string | number>>([])
  /** An Undo belongs to the step and measurement it was offered on: one tapped after that does nothing. */
  const undoRound = useRef(0)
  const dismissUndos = () => { undoRound.current++; for (const id of undoToasts.current.splice(0)) toast.dismiss(id) }
  useEffect(() => dismissUndos, [step])
  // The Undo sits above the bar at the bottom, whatever the bar's height is: it must never cover Total or Continue (app/globals.css).
  useEffect(() => {
    const bar = barRef.current?.closest<HTMLElement>('.fixed')
    if (!bar) return
    const root = document.documentElement
    const set = () => root.style.setProperty('--builder-bar-clear', `${Math.max(0, window.innerHeight - bar.getBoundingClientRect().top) + 8}px`)
    set()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(set)
    watch?.observe(bar)
    window.addEventListener('resize', set)
    return () => { watch?.disconnect(); window.removeEventListener('resize', set); root.style.removeProperty('--builder-bar-clear') }
  }, [loading, step])
  const removeLineItem = (id: string) => {
    const at = lineItems.findIndex((l) => l.id === id)
    const gone = lineItems[at]
    if (gone && !gone.auto_kind) {
      const round = undoRound.current
      undoToasts.current.push(toast.undo(`Removed: ${gone.name}`, () => {
        if (round !== undoRound.current) return
        if (isBaseLine(gone)) setBaseRemoved(false)
        setLineItems((prev) => {
          // Never twice: not this line again, nor a second base price beside one added since.
          if (prev.some((l) => l.id === gone.id || (isBaseLine(gone) && isBaseLine(l)))) return prev
          const next = [...prev]
          next.splice(Math.min(at, next.length), 0, gone)
          return next
        })
      }))
    }
    if (isBaseLine({ id })) setBaseRemoved(true)
    setLineItems(prev => prev.filter(item => item.id !== id || item.auto_kind)) // an automatic charge goes when its item's quantity no longer owes it
    setQuantityDrafts(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  // Measure gutters → "Put on quote": the deal's feet on the company's gutter item (components/proposals/useGutterStart.ts).
  useGutterStart({
    mode: searchParams.get('gutters'), opportunityId: effectiveOpportunityId, loading, status: savedQuote?.sent ? 'sent' : null,
    items: itemsById, lines: lineItems, setItemQuantity, setLineQuantity: (id, qty) => updateLineItem(id, 'quantity', qty),
    onStart: (mode) => {
      if (mode === 'only' && !editingProposalId) setForm((prev) => ({ ...prev, title: 'Gutters' })) // roofing-ok: gutter words only show with the gutterMeasure switch on
      // Straight to the items; a new quote with a customer detail missing, or one with the roof, starts at the top as usual.
      if (editingProposalId || (mode === 'only' && form.customer_name?.trim() && form.customer_phone?.trim() && form.customer_address?.trim() && (!squaresOn || form.customer_email?.trim()))) setStep(5)
    },
  })

  const isPercentageItem = (item: LineItem): boolean => isPercentageLineItem(item)

  /** Rates applied to this quote: null = legacy single typed rate (form.tax_rate). */
  const keptRates = savedQuote?.sent ? keptTaxRates(salesTax, savedQuote.taxLines) : null
  const appliedTaxRates = taxRateIds === null ? null : (keptRates ?? taxRatesByIds(salesTax, taxRateIds))

  /** The lines the stored total counts (unticked optional lines are out): the ONE list the totals AND the margin bar read. */
  const countedLineItems = lineItems.filter((li) => !li.is_optional || li.optional_default_on)

  const calculateTotals = () => {
    // One calculation for screen and server (lib/proposal-pricing-visibility → lib/sales-tax), in integer cents.
    // Optional lines the customer starts with unticked are not in the stored total (lib/quotes/pricing.ts agrees).
    const counted = countedLineItems
    const t = computeProposalTotals({
      items: counted,
      discountPercent: form.discount_percent,
      discountAmount: form.discount_amount,
      rates: appliedTaxRates,
      legacyRatePercent: form.tax_rate,
      exempt: customerTaxExempt,
    })
    const baseSubtotalCents = counted.reduce((sum, item, i) => sum + (isPercentageItem(item) ? 0 : t.lineCents[i]), 0)
    const subtotal = fromCents(t.subtotalCents)
    const baseSubtotal = fromCents(baseSubtotalCents)
    const percentageTotal = fromCents(t.subtotalCents - baseSubtotalCents)
    const discountAmount = fromCents(t.discountCents)
    const afterDiscount = fromCents(t.subtotalCents - t.discountCents)
    const taxAmount = fromCents(t.taxCents)
    const total = fromCents(t.totalCents)
    const taxRows = t.legacy
      ? [{ label: legacyTaxLabel(form.tax_rate), amount: taxAmount }]
      : t.exempt
        ? [{ label: 'Sales tax (exempt)', amount: 0 }]
        : t.taxLines.map((l) => ({ label: taxLineLabel(l), amount: fromCents(l.amount_cents) }))
    const monthlyPayment = form.financing_available 
      ? calculateMonthlyPayment(total, form.financing_rate || 0, form.financing_term_months || 60)
      : 0

    return { 
      subtotal: subtotal || 0, 
      baseSubtotal: baseSubtotal || 0,
      percentageTotal: percentageTotal || 0,
      discountAmount: discountAmount || 0, 
      afterDiscount: afterDiscount || 0, 
      taxAmount: taxAmount || 0, 
      total: total || 0, 
      monthlyPayment: monthlyPayment || 0,
      taxRows,
      taxLines: t.legacy ? null : t.taxLines,
      taxableSubtotal: fromCents(t.taxableCents),
      taxExempt: !t.legacy && t.exempt,
    }
  }

  const calculateMonthlyPayment = (principal: number, annualRate: number, months: number) => {
    const monthlyRate = annualRate / 100 / 12
    if (monthlyRate === 0) return principal / months
    return principal * (monthlyRate * Math.pow(1 + monthlyRate, months)) / (Math.pow(1 + monthlyRate, months) - 1)
  }

  /** Scratch pad → Save as quote for a customer priced from another list: keep the deal, move the lines, save nothing yet. */
  const moveScratchToCustomerList = async (attach: FastStartDone) => {
    setResolvedOpportunityId(attach.opportunityId)
    setForm((prev) => ({ ...prev, customer_name: attach.customer.name, customer_phone: attach.customer.phone, customer_email: attach.customer.email, customer_address: attach.customer.address }))
    setStep(5)
    if (!attach.priceListId) {
      setListMoved({ unmatched: lineItems.filter((l) => l.pricebook_item_id && !l.auto_kind).map((l) => l.name) })
      return
    }
    try {
      const params = new URLSearchParams({ items_for_list: attach.priceListId, opportunity_id: attach.opportunityId })
      const response = await fetch(`/api/proposals/builder?${params.toString()}`)
      if (!response.ok) throw new Error('load failed')
      const data = await response.json()
      const newItems: PricebookItem[] = [...(data.pricebookItems || []), ...(data.adders || [])]
      const moved = moveLinesToList(lineItems, newItems, (id) => itemsById.get(id)?.name ?? null)
      setPricebookItems(data.pricebookItems || [])
      setAdders(data.adders || [])
      setPriceListId(data.priceListId ?? attach.priceListId)
      setLineItems(moved.lines)
      setListMoved({ unmatched: moved.unmatched })
    } catch {
      setListMoved({ unmatched: lineItems.filter((l) => l.pricebook_item_id && !l.auto_kind).map((l) => l.name) })
    }
  }

  /** A $0 quote is asked about once: a yes holds until the quote has a price again (a failed save or the scratch pad's sheet never asks twice). */
  const zeroQuoteOk = useRef(false)
  const isZeroQuote = () => nothingToCharge(toCents(calculateTotals().total), recurringLines.filter(isCountedLine).reduce((n, l) => n + toCents(l.unit_price), 0))
  /** Never "draft" once the customer has it: sent, opened, or holding a link that still opens. */
  const zeroSaveLabel = () => (savedQuote?.sent || savedQuote?.liveLink ? `Save ${pwLower}` : 'Save draft')
  const saysZeroIsFine = async () => {
    if (!isZeroQuote()) { zeroQuoteOk.current = false; return true }
    if (!zeroQuoteOk.current) zeroQuoteOk.current = await confirmDialog({ title: `This ${pwLower} is $0. Save it anyway?`, ...(hasUntickedPricedOption([...lineItems, ...recurringLines]) ? { description: TICK_AN_OPTION } : {}), confirmLabel: zeroSaveLabel() })
    return zeroQuoteOk.current
  }

  const saveProposal = async (attach?: FastStartDone) => {
    // Scratch pad: nothing is written until the customer is set through Fast start; its sheet calls back here with the deal.
    if (scratch && !attach && !resolvedOpportunityId) {
      if (await saysZeroIsFine()) setScratchSheetOpen(true)
      return
    }
    // Line prices follow the item row's list: a customer priced from another list (a builder) never gets the scratch list's prices.
    // Move the lines to their list by item name and stop, so the person checks before saving.
    if (attach && scratch && (attach.priceListId === undefined || (attach.priceListId ?? null) !== (priceListId ?? null))) {
      await moveScratchToCustomerList(attach)
      return
    }
    // One save at a time: armed before any await, so a double tap never sends two creates.
    if (savingRef.current) return
    const who = attach
      ? { customer_name: attach.customer.name, customer_phone: attach.customer.phone, customer_email: attach.customer.email, customer_address: attach.customer.address }
      : { customer_name: form.customer_name, customer_phone: form.customer_phone, customer_email: form.customer_email, customer_address: form.customer_address }
    // Validate required fields
    const missingFields: string[] = []
    if (!who.customer_name?.trim()) missingFields.push('Customer Name')
    if (!who.customer_phone?.trim()) missingFields.push('Phone Number')
    if (!who.customer_address?.trim()) missingFields.push('Address')
    // Email is only needed to email the quote link (the quote page asks then); text and print work without it.
    if (squaresOn && !who.customer_email?.trim()) missingFields.push('Email')
    if (attach) {
      // The deal exists now: keep it and the customer on the page, so a missing field is fixed in step 1 and saved onto THIS deal.
      setResolvedOpportunityId(attach.opportunityId)
      setForm((prev) => ({ ...prev, ...who }))
    }

    if (missingFields.length > 0) {
      toast.error(`Please fill in required fields: ${missingFields.join(', ')}`)
      setStep(1) // Go back to customer info step
      return
    }

    // Tax switched off since an unsent quote was saved with it: saving takes the tax off, so say both totals first.
    if (!chargesTax && taxRateIds !== null && savedQuote && !savedQuote.sent && savedQuote.taxLines?.some((l) => l.amount_cents > 0)) {
      const next = calculateTotals().total
      if (Math.abs(next - savedQuote.total) >= 0.005 && !window.confirm(`Sales tax is now off for your company, so saving takes the tax off this quote.\n\nOld total: ${formatMoney(savedQuote.total)}\nNew total: ${formatMoney(next)}\n\nSave with the new total?`)) return
    }

    savingRef.current = true
    if (!(await saysZeroIsFine())) {
      savingRef.current = false
      return
    }
    setSaving(true)

    try {
      const totals = calculateTotals()

      const proposalData = {
        opportunity_id: attach?.opportunityId || effectiveOpportunityId || null,
        customer_name: who.customer_name,
        customer_email: who.customer_email,
        customer_phone: who.customer_phone,
        customer_address: who.customer_address,
        title: form.title,
        subtotal: totals.subtotal,
        discount_amount: totals.discountAmount,
        discount_percent: form.discount_percent,
        // Legacy quotes keep the typed rate; rate-based quotes store the stacked total plus the per-rate snapshot.
        tax_rate: appliedTaxRates ? combinedTaxPercent(appliedTaxRates) : form.tax_rate,
        tax_amount: totals.taxAmount,
        ...(totals.taxLines
          ? { tax_lines: totals.taxLines, taxable_subtotal: totals.taxableSubtotal, tax_exempt: totals.taxExempt }
          : {}),
        total: totals.total,
        financing_available: form.financing_available,
        financing_program_id: form.financing_program_id,
        financing_term_months: form.financing_term_months,
        financing_rate: form.financing_rate,
        monthly_payment: totals.monthlyPayment,
        scope_of_work: form.scope_of_work,
        materials_description: form.materials_description,
        warranty_info: form.warranty_info,
        // No roof on this quote: no squares either, or the contract and the job would read a roof.
        measured_squares: !withoutRoof && baseSquares > 0 ? Number(baseSquares.toFixed(2)) : null,
        // Only after the rep tapped "Use it" on a newer measurement.
        ...(chosenMeasurementId ? { roof_measurement_id: chosenMeasurementId } : {}),
        sold_waste_percent: !withoutRoof && effectiveWastePercent > 0 ? Number(effectiveWastePercent.toFixed(2)) : null,
        sold_squares: !withoutRoof && totalSquaresWithWaste > 0 ? Number(totalSquaresWithWaste.toFixed(2)) : null,
        recommended_order_squares: !withoutRoof && recommendedOrderSquares > 0 ? recommendedOrderSquares : null,
        accent_color: form.accent_color,
        // Only a company with several price lists records which one this quote used.
        ...(priceLists.length > 1 && priceListId ? { pricebook_id: priceListId } : {}),
      }

      // Automatic small-order lines are not sent: the server rebuilds them from the price book.
      const lineItemsData = [...lineItems.filter((li) => li.auto_kind !== 'small_order'), ...recurringLines].map((item, idx) => ({
        pricebook_item_id: item.pricebook_item_id,
        category: item.category,
        name: item.name,
        description: item.description,
        unit: item.unit,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total,
        is_adder: item.is_adder,
        show_to_customer: item.show_to_customer ?? false,  // Include customer visibility
        price_type: item.price_type ?? null, // read by the server's tax/total check, not stored
        ...(appliedTaxRates ? { taxable: item.taxable ?? null } : {}),
        ...(item.is_optional ? { is_optional: true, optional_default_on: item.optional_default_on === true } : {}),
        ...(item.price_option_key ? { price_option_key: item.price_option_key } : {}),
        ...(item.measured_sqft ? { measured_sqft: item.measured_sqft } : {}),
        ...(follows(item) ? { price_list_follow: true } : {}),
        ...(priceLock?.on && item.price_reason?.trim() ? { price_reason: item.price_reason.trim() } : {}),
        ...(item.service_plan_template_id ? { service_plan_template_id: item.service_plan_template_id, plan_start_date: item.plan_start_date, plan_weekday: item.plan_weekday ?? null } : {}),
      }))

      const response = await fetch('/api/proposals/builder', {
        method: editingProposalId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          editingProposalId
            ? {
                proposal_id: editingProposalId,
                loaded_updated_at: loadedUpdatedAt,
                proposal: proposalData,
                lineItems: lineItemsData,
                smallOrderEdits: chargeEdits,
              }
            : {
                proposal: proposalData,
                lineItems: lineItemsData,
                smallOrderEdits: chargeEdits,
              }
        ),
      })

      if (!response.ok) {
        const data = await response.json()
        // The row may already be written (a later step failed): keep the stamp current so the retry is not refused as stale.
        if (typeof data?.proposal?.updated_at === 'string') setLoadedUpdatedAt(data.proposal.updated_at)
        console.error('Failed to save proposal:', data.error)
        toast.error(`Failed to save ${pwLower}: ${data.error || 'Unknown error'}`)
        savingRef.current = false
        setSaving(false)
        return
      }

      const { proposal, priceNote, priceApproval } = await response.json()
      if (typeof priceNote === 'string' && priceNote) toast(priceNote)
      if (priceApproval?.state === 'needed') toast('Saved. This price is below your limit, so it needs an owner’s OK before it can go out.')
      setSaved(true)
      router.replace(`/proposals/${proposal.id}`)
    } catch (error) {
      savingRef.current = false
      console.error('Error saving proposal:', error)
      toast.error(`Failed to save ${pwLower}: ${error instanceof Error ? error.message : 'Unknown error'}`)
    } finally {
      setSaving(false)
    }
  }

  // Calculate totals with fallback for safety
  const totals = calculateTotals() || {
    subtotal: 0,
    baseSubtotal: 0,
    percentageTotal: 0,
    discountAmount: 0,
    afterDiscount: 0,
    taxAmount: 0,
    total: 0,
    monthlyPayment: 0,
    taxRows: [] as { label: string; amount: number }[],
    taxLines: null,
    taxableSubtotal: 0,
    taxExempt: false,
  }

  const displayMonthlyPayment =
    form.financing_available && form.financing_program_id && financingEstimate
      ? financingEstimate.monthly_payment
      : totals.monthlyPayment

  const displayFinancedContractTotal =
    form.financing_available && form.financing_program_id && financingEstimate
      ? financingEstimate.financed_contract_total
      : null
  const primaryDisplayTotal =
    displayFinancedContractTotal != null && displayFinancedContractTotal > 0
      ? displayFinancedContractTotal
      : totals.total

  useEffect(() => {
    let cancelled = false
    if (!form.financing_available || !form.financing_program_id) {
      setFinancingEstimate(null)
      return
    }
    const t = calculateTotals()
    const total = t.total
    fetch(
      `/api/financing-programs/estimate?program_id=${encodeURIComponent(form.financing_program_id)}&total=${encodeURIComponent(String(total))}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        setFinancingEstimate({
          monthly_payment: data.monthly_payment,
          financed_contract_total: data.financed_contract_total,
        })
      })
      .catch(() => {
        if (!cancelled) setFinancingEstimate(null)
      })
    return () => {
      cancelled = true
    }
  }, [
    form.financing_available,
    form.financing_program_id,
    form.discount_percent,
    form.discount_amount,
    form.tax_rate,
    form.financing_rate,
    form.financing_term_months,
    lineItems,
  ])

  /** Quick pricing Items step (company switch quoteMargin.quickPricing; simple quotes only). Off = the builder as before. */
  const quickPricingOn = simple && quoteExtras?.quickPricing === true
  /** Scratch pad (?scratch=1): price with Quick pricing, nothing written until "Save as quote". Only a NEW quote with no deal. */
  const scratch = quickPricingOn && searchParams.get('scratch') === '1' && !opportunityId && !proposalIdParam && !editingProposalId
  // Scratch pad opens on the items; leaving with unsaved lines asks first (the browser's own "Leave site?" prompt).
  useEffect(() => { if (scratch) setStep((st) => (st === 1 ? 5 : st)) }, [scratch])
  /** The lines as a save would keep them. Compared with what the page opened with, so putting a change back is not unsaved work. */
  const linesNow = JSON.stringify([...lineItems, ...recurringLines].map((l) => [l.name, l.quantity, l.unit, l.unit_price, l.taxable ?? null, l.is_optional === true, l.optional_default_on === true, l.price_reason ?? '', l.plan_start_date ?? null, l.plan_weekday ?? null]))
  useEffect(() => { if (loading || !touchedPage.current) savedLines.current = linesNow }, [loading, linesNow])
  const unsaved = !loading && !saving && !saved && touchedPage.current && linesNow !== savedLines.current
  useLeaveWarning(unsaved)

  // Someone at a keyboard starts on the first customer box still empty. A phone keeps its keyboard down.
  useEffect(() => {
    if (loading || step !== 1 || !window.matchMedia?.('(pointer: fine)').matches) return
    const empty = Array.from(customerRef.current?.querySelectorAll<HTMLInputElement>('input[required]') ?? []).find((i) => !i.value.trim())
    empty?.focus({ preventScroll: true })
  }, [loading, step])

  // The bar's Total: hidden until there is a real price, and never hidden again after that.
  const priceReady = hasRealPrice({ lines: lineItems, simple, editing: !!editingProposalId, step })
  const [priced, setPriced] = useState(false)
  useEffect(() => { if (priceReady) setPriced(true) }, [priceReady])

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

  // The item in the quantity box: its size options (if any) and the price the box shows right now.
  // Simple quote: the whole price list in one picker (items and add-ons alike), grouped by each item's own category.
  const simpleItems = [...pricebookItems, ...adders.filter((a) => !pricebookItems.some((p) => p.id === a.id))]
  /** What the Items / add-ons step offers. */
  const listItems = simple ? simpleItems : adders
  const simpleCategories = Array.from(
    simpleItems
      .map((i) => i.adder_category || i.category)
      .filter(Boolean)
      .reduce((m, c) => { const l = priceListCategoryLabel(c).toLowerCase(); return m.has(l) ? m : m.set(l, c) }, new Map<string, string>())
      .values()
  )
  const modalOptions = quantityModalItem ? readPriceOptions(quantityModalItem.price_options) : []
  // The price shown in the quantity box is the same one rule the line gets (size option, or the quantity break at the typed quantity).
  const modalPrice = quantityModalItem
    ? (modalOptions.find((o) => o.key === quantityModalOption)?.price ?? (modalOptions.length ? 0 : (() => { const r = resolveLinePrice({ item: quantityModalItem, qty: quantityModalValue }); return r.ok ? r.line.unitPrice : Number(quantityModalItem.unit_price) || 0 })()))
    : 0
  const modalBreaks = quantityModalItem && modalOptions.length === 0 ? readQuantityBreaks(quantityModalItem.quantity_breaks) : []
  const modalSmallOrder = quantityModalItem ? readSmallOrder(quantityModalItem.small_order) : null
  const modalCoverage = quantityModalItem && Number(quantityModalItem.coverage_sqft) > 0 ? Number(quantityModalItem.coverage_sqft) : 0
  /** Waste % for this line (company default, editable here; only when the company set a default — lib/quote-margin.ts). */
  const modalWasteOn = quoteExtras?.sodWastePercent != null
  const modalWaste = (() => {
    if (!modalWasteOn) return 0
    const n = parseDraftFloat(quantityModalWasteRaw)
    return n !== null && n >= 0 && n <= 50 ? n : quoteExtras?.sodWastePercent ?? 0
  })()
  /** Square feet → whole units (sod: 475 sq ft a pallet, rounded up), filled into the quantity box. */
  const applySqftToQuantity = (sqft: number) => {
    const units = unitsForArea(sqft, modalCoverage, modalWaste)
    if (units === null) return
    setQuantityModalSqft(sqft)
    setQuantityModalNumber(units)
  }
  /** Measure yard: the newest saved yard measurement for this deal (the existing area-measure tool; nothing is measured here). */
  const applyMeasuredYard = async () => {
    if (!effectiveOpportunityId) return setQuantityModalYard({ state: 'none' })
    setQuantityModalYard({ state: 'loading' })
    try {
      const res = await fetch(`/api/area-measure?opportunity_id=${encodeURIComponent(effectiveOpportunityId)}`)
      if (res.status === 404) return setQuantityModalYard({ state: 'off' })
      if (!res.ok) return setQuantityModalYard({ state: 'error' })
      const lawn = Number(((await res.json()) as { latest?: { lawn_sqft?: number | string } | null }).latest?.lawn_sqft)
      if (!(lawn > 0)) return setQuantityModalYard({ state: 'none' })
      setQuantityModalSqftRaw(String(Math.round(lawn)))
      setQuantityModalSqftOpen(true)
      applySqftToQuantity(lawn)
      setQuantityModalYard({ state: 'idle' })
    } catch {
      setQuantityModalYard({ state: 'error' })
    }
  }

  /** A new quote with squares that never got its roofing-type line (an existing quote keeps the lines it was saved with). */
  const needsBase = squaresOn && !editingProposalId && !noRoof && !baseRemoved && !!selectedRoofingType && totalSquaresWithWaste > 0 && !lineItems.some(isBaseLine)

  const continueFromType = (to = 4) => {
    // The type selected on arrival counts as chosen: its line is added here if no tap added it. Checked against `prev`, so a double tap adds one.
    if (needsBase && selectedRoofingType) {
      const base = buildRoofingLineItem(selectedRoofingType)
      setLineItems(prev => (prev.some(isBaseLine) ? prev : [base, ...prev]))
    }
    // If tear-off is selected and an option is chosen, add it to line items
    if (isTearOff === true && selectedTearOff) {
      const quantity = selectedTearOff.unit === 'square' ? totalSquaresWithWaste : 1
      const newLineItem: LineItem = {
        id: crypto.randomUUID(),
        pricebook_item_id: selectedTearOff.id,
        category: 'Tear-off',
        name: selectedTearOff.name,
        description: rw('Removal of existing roofing material', 'Removal of existing material'),
        unit: selectedTearOff.unit,
        quantity: quantity,
        unit_price: selectedTearOff.unit_price,
        line_total: quantity * selectedTearOff.unit_price,
        is_adder: true,
      }
      setLineItems(prev => (prev.some(item => item.category === 'Tear-off') ? prev : [...prev, newLineItem]))
    }
    setStep(to)
  }

  /** The step bar: going forward past the roofing-type step is Continue; a quote that has no base price yet stops there first. */
  const goToStep = (to: number) => {
    if (step === 3 && to > 3) continueFromType(to)
    else if (step < 3 && to > 3 && needsBase) setStep(3)
    else setStep(to)
  }

  /** Gutters or siding only: take off what this step (and the measurement) put on the quote. Tapping a type brings it back. */
  const chooseNoRoof = () => {
    const warranty = selectedRoofingType?.default_warranty_text
    setNoRoof(true)
    setSelectedRoofingType(null)
    setForm(prev => ({ ...prev, title: prev.title === ROOFING_PROPOSAL_TITLE ? pw : prev.title, roofing_type_id: null, warranty_info: warranty && prev.warranty_info === warranty ? '' : prev.warranty_info }))
    setIsTearOff(null)
    setSelectedTearOff(null)
    setTearOffOptions([])
    capLineItemsInjectedRef.current = false
    setLineItems(prev => prev.filter(l => !isBaseLine(l) && l.category !== 'Tear-off' && l.id !== 'ridge-cap-auto' && l.id !== 'hip-cap-auto'))
  }

  const isBase = (l: LineItem) => !onAddOns(l)
  const isChosen = (l: LineItem) => simple || onAddOns(l)
  const missingCustomer = [
    !form.customer_name?.trim() && 'name',
    squaresOn && !form.customer_email?.trim() && 'email',
    !form.customer_phone?.trim() && 'phone',
    !form.customer_address?.trim() && 'address',
  ].filter(Boolean) as string[]
  /** "$55/mo + tax", "$45 per visit": what one recurring line costs, and all of them together. */
  const recurringPrice = (l: LineItem) => {
    const tpl = planTemplates.find((t) => t.id === l.service_plan_template_id)
    return `${packageMoney(Number(l.unit_price) || 0)}${tpl?.package ? '/mo' : tpl ? ` ${tpl.basisLabel}` : ''}${tpl?.package?.taxable ? ' + tax' : ''}`
  }
  const recurringText = recurringLines.map(recurringPrice).join(' + ')
  const recurringNeedsPrice = recurringLines.some((l) => !(Number(l.unit_price) > 0))
  const marginBarOn = !!quoteMargin && step !== 6
  const goldBtn = 'min-h-[48px] rounded-ui bg-brand-700 px-5 max-[359px]:px-3 py-2 text-base font-semibold leading-tight text-white hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed'
  const quietBtn = 'min-h-[48px] rounded-ui border border-gray-300 bg-white px-4 text-base font-medium text-ink hover:bg-gray-50 disabled:cursor-not-allowed disabled:bg-gray-200'
  /** A picked filter is outlined, not gold: the step has one gold button. */
  const chip = (on: boolean) => cn('min-h-tap shrink-0 whitespace-nowrap rounded-ui border px-3 text-ui-sm text-ink', on ? 'border-ink bg-inset font-semibold' : 'border-surface-line bg-surface font-medium hover:bg-inset')
  const backTo = (to: number) => (
    <button type="button" onClick={() => setStep(to)} className={`${quietBtn} shrink-0 max-sm:min-w-[48px] max-sm:px-0`}>
      <span aria-hidden="true" className="sm:hidden">←</span>
      <span className="max-sm:sr-only">Back</span>
    </button>
  )
  /** "Not complete" on Review: to the step that holds the items, with the cursor on what is missing (a typed line's empty rate, else the add row). */
  const goAddPrice = () => {
    const onBase = !simple && ['admin', 'operations'].includes(userRole) && pricebookItems.length > 0
    flushSync(() => setStep(onBase ? 4 : 5)) // drawn at once, so the focus is still inside the tap and a phone opens its keyboard
    const unpriced = Array.from(document.querySelectorAll<HTMLInputElement>('input[data-rate]')).find((i) => !(Number(i.value) > 0))
    const box = unpriced ?? document.querySelector<HTMLInputElement>('[data-testid="typed-line"] input[aria-label="Line name"]')
    // No box to type into (nothing unpriced and no typed lines): the step's heading, never the top of the page.
    const target = box ?? document.querySelector<HTMLElement>('[data-step-heading]')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'center' })
  }
  /** Some lines priced and others at $0: said quietly beside Save, never blocking. */
  const unpricedNote = () => {
    const n = [...lineItems.filter((l) => !isIncluded(l)), ...recurringLines].filter((l) => !Number(l.unit_price)).length
    return n === 0 ? undefined : n === 1 ? '1 line has no price' : `${n} lines have no price`
  }
  const stepButtons: { hint?: string; bad?: boolean; /** The hint is a way to the fix. */ go?: () => void; buttons: ReactNode } =
    step === 1
      ? {
          hint: missingCustomer.length ? `Add ${missingCustomer.join(', ')} to continue.` : undefined,
          buttons: (
            <button type="button" onClick={() => setStep(simple ? 5 : squaresOn ? 2 : 3)} disabled={missingCustomer.length > 0} className={goldBtn}>Continue</button>
          ),
        }
      : step === 2
        ? { buttons: <>{backTo(1)}<button type="button" onClick={() => setStep(3)} className={goldBtn}><span>Continue</span><span className="max-sm:sr-only"> {rw('to Roofing Type', 'to Service Type')}</span></button></> }
        : step === 3
          ? {
              hint: roofingTypes.length > 0 && !selectedRoofingType && !noRoof ? rw('Pick a roofing type to continue.', 'Pick a service type to continue.') : undefined,
              buttons: <>{backTo(squaresOn ? 2 : 1)}<button type="button" onClick={() => continueFromType()} disabled={roofingTypes.length > 0 && !selectedRoofingType && !noRoof} className={goldBtn}><span>Continue</span><span className="max-sm:sr-only"> to Pricing</span></button></>,
            }
          : step === 4
            ? { buttons: <>{backTo(3)}<button type="button" onClick={() => setStep(5)} className={goldBtn}><span>Continue</span><span className="max-sm:sr-only"> {rw('to Add-ons', `to ${t(orgProfile, 'addOns')}`)}</span></button></> }
            : step === 5
              ? scratch
                ? {
                    buttons: <>{backTo(simple ? 1 : 4)}<button type="button" onClick={() => void saveProposal()} disabled={saving || recurringNeedsPrice} data-testid="scratch-save" className={goldBtn}>{saving ? 'Saving...' : `Save as ${pwLower}`}</button></>,
                  }
                : {
                    hint: recurringNeedsPrice ? 'Enter a price on each recurring service to continue.' : undefined,
                    bad: recurringNeedsPrice,
                    buttons: <>{backTo(simple ? 1 : 4)}<button type="button" onClick={() => setStep(6)} disabled={recurringNeedsPrice} className={goldBtn}>Review {pw}</button></>,
                  }
              : {
                  // A quote with no price can still be saved (it asks first): say beside Save why it is not complete.
                  hint: saving ? 'Saving, one moment…' : !isZeroQuote() ? unpricedNote()
                    : hasUntickedPricedOption([...lineItems, ...recurringLines]) ? TICK_AN_OPTION
                    : lineItems.length + recurringLines.length === 0 ? 'Price missing: add an item' : 'Price missing: enter a price',
                  go: !saving && isZeroQuote() && !hasUntickedPricedOption([...lineItems, ...recurringLines]) ? goAddPrice : undefined,
                  buttons: (
                    <>
                      {backTo(5)}
                      {/* Saving never sends: the quote page it opens has the link to email and Mark as presented or sent. */}
                      <button type="button" onClick={() => void saveProposal()} disabled={saving} className={goldBtn}>{saving ? 'Saving...' : isZeroQuote() ? zeroSaveLabel() : `Save ${pwLower}`}</button>
                    </>
                  ),
                }
  /** Beside the editing area on a computer; the Review step already is the preview. Drawn from what is on the screen, so it follows every key with no request. */
  const sidePreview = wide && step !== 6
  /** Picking the roofing type: the price everywhere is the type's own estimate, before tax and add-ons (the bar, the preview and the step's box say one thing). */
  const baseEstimate = step === 3 && selectedRoofingType && totalSquaresWithWaste > 0 ? formatMoney(totalSquaresWithWaste * (selectedRoofingType.price_per_square || 0)) : null
  /** The customer reads every line by name on their online quote; without online approval the PDF names them for a company that itemizes, and a roofing one's only when marked to show. */
  const namedForCustomer = (l: LineItem) => orgFeatures.quoteApproval || orgProfile.id !== 'roofing' || l.show_to_customer === true
  const previewLine = (l: LineItem) => {
    const cents = shownLineCents(l, lineItems)
    return {
      id: l.id,
      name: l.name,
      // As their online page writes it (nothing for one of something) or as the PDF does ("1 each", and no description).
      detail: isPercentageItem(l) || l.auto_kind ? '' : orgFeatures.quoteApproval ? quantityWithUnit(Math.round(l.quantity * 100) / 100, l.unit) : `${shownQty(l.quantity)} ${shortUnit(l.unit)}`,
      description: orgFeatures.quoteApproval && !l.auto_kind ? (l.description ?? '').trim() : '',
      // A discount line keeps its amount even when prices are hidden, as on the customer's page.
      ...(showLinePrices || cents < 0 ? { amount: formatMoney(cents / 100) } : l.auto_kind ? { amount: 'Added to total' } : {}),
    }
  }
  const optionalForCustomer = (l: LineItem) => orgFeatures.quoteApproval && l.is_optional === true
  /** Staff note above the preview: how much of this the customer reads. */
  const previewNote = orgFeatures.quoteApproval
    ? `Their online ${pwLower} names each line${showLinePrices ? ' with its price' : ', with no price per line'}.`
    : orgProfile.id !== 'roofing' ? null : 'They see one total. Lines are not listed.'
  const preview = (side = false) => (
    <QuotePreview
      side={side}
      form={form}
      company={brand.name && brand.name !== GENERIC_BRAND_NAMES.name ? brand.name : undefined}
      companyColor={quoteColors[0]}
      totals={totals}
      total={primaryDisplayTotal}
      priced={priced || priceReady}
      taxRows={totals.taxRows.filter((row) => chargesTax || row.amount > 0)}
      monthlyPayment={displayMonthlyPayment}
      included={side && baseEstimate ? [] : lineItems.filter((l) => !optionalForCustomer(l) && isCountedLine(l) && namedForCustomer(l)).map(previewLine)}
      options={lineItems.filter(optionalForCustomer).map((l) => ({ ...previewLine(l), inTotal: l.optional_default_on === true }))}
      linePrices={showLinePrices}
      estimate={side ? baseEstimate : null}
      recurring={recurringLines.map((l) => ({ id: l.id, name: l.name, price: recurringPrice(l), termMonths: planTemplates.find((t) => t.id === l.service_plan_template_id)?.package?.termMonths }))}
      recurringOnly={lineItems.length === 0 && recurringLines.length > 0}
    />
  )
  const steps = simple
    ? [
        { num: 1, label: 'Customer Info' },
        { num: 5, label: 'Items' },
        { num: 6, label: 'Review' },
      ]
    : [
        { num: 1, label: 'Customer Info' },
        ...(squaresOn ? [{ num: 2, label: 'Waste' }] : []),
        { num: 3, label: rw('Roofing Type', 'Service Type') },
        { num: 4, label: 'Items' },
        { num: 5, label: rw('Add-Ons', t(orgProfile, 'addOns')) },
        { num: 6, label: 'Review' },
      ]
  const stepAt = steps.findIndex((s) => s.num === step)
  const stepBar = (
    <div ref={barRef} onClickCapture={() => { touchedPage.current = true }} className="mx-auto flex w-full max-w-7xl flex-col gap-1" data-testid="builder-bar">
      {stepButtons.hint && stepButtons.go ? (
        <button type="button" onClick={stepButtons.go} className="inline-flex min-h-tap items-center gap-1.5 self-end text-right text-[15px] font-semibold text-amber-800 underline underline-offset-2"><TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />{stepButtons.hint}</button>
      ) : stepButtons.hint ? (
        <p className={`text-right text-sm font-medium ${stepButtons.bad ? 'text-red-700' : 'text-ink'}`} data-testid={stepButtons.bad ? 'recurring-price-block' : undefined} role={saving ? 'status' : undefined}>{stepButtons.hint}</p>
      ) : null}
      <div className="flex items-center justify-end gap-2 sm:gap-3">
        {/* The running total is on the bar at every step. Before there is a real price it says so, never $0. */}
        <div className={`mr-auto ${lineItems.length === 0 && recurringText ? 'min-w-0' : 'shrink-0'}`} data-testid="builder-total">
          {lineItems.length === 0 && recurringText ? (
            <>
              <p className="text-sm font-medium text-ink">Recurring</p>
              <p className="truncate text-base font-bold tabular-nums text-ink sm:text-2xl" title={recurringText}>{recurringText}</p>
            </>
          ) : (
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-1">
              <p className="text-sm font-medium text-ink max-sm:col-span-2">{baseEstimate ? 'Estimated base' : 'Total'}</p>
              {recurringText ? <p className="truncate text-sm font-medium text-ink max-sm:order-3 max-sm:col-span-2"> + {recurringText}</p> : null}
              {baseEstimate || priced || priceReady ? <p className="col-span-2 whitespace-nowrap text-xl font-bold tabular-nums text-ink sm:text-3xl">{baseEstimate ?? formatMoney(primaryDisplayTotal || 0)}</p> : <p className="col-span-2 text-base font-bold text-ink sm:text-xl">No price yet</p>}
            </div>
          )}
        </div>
        {stepButtons.buttons}
      </div>
    </div>
  )

  return (
    <div {...selectNumbers} className={`min-h-screen ${toneClass(uiTone, 'page', 'bg-gray-100')}`}>
      <Nav />
      <p className="sr-only" role="status">{addedNote}</p>
      
      <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6" onPointerDownCapture={() => { touchedPage.current = true }} onClickCapture={() => { touchedPage.current = true }} onKeyDownCapture={() => { touchedPage.current = true }} onChangeCapture={() => { touchedPage.current = true }}>
        <PageHeader
          inline
          back={effectiveOpportunityId ? { href: `/opportunities/${effectiveOpportunityId}`, label: 'Opportunity' } : { href: '/proposals', label: `${pw}s` }}
          title={phone && stepAt > 0 ? `Step ${stepAt + 1} of ${steps.length} · ${steps[stepAt].label}` : `${editingProposalId ? 'Edit' : 'New'} ${pwLower}`}
          className="max-sm:[&_h1]:col-span-2 max-sm:[&_h1]:text-[1.25rem] max-sm:[&_h1]:leading-7"
          actions={(
            <nav aria-label="Steps" className="flex items-center gap-0.5 sm:gap-4">
              {(() => {
                return steps.map((s, idx) => {
                  const state = stepState(s.num, { step, reached, customer: missingCustomer.length === 0, type: roofingTypes.length === 0 || !!selectedRoofingType || noRoof, items: hasValidItems(lineItems, recurringLines) })
                  return (
                    <button
                      key={s.num}
                      type="button"
                      onClick={() => goToStep(s.num)}
                      aria-current={state === 'current' ? 'step' : undefined}
                      aria-label={`Step ${idx + 1}, ${s.label}, ${state}`}
                      className="flex min-h-tap min-w-[30px] shrink-0 max-[359px]:min-w-[25px] items-center justify-center gap-2 text-ui-sm text-ink"
                    >
                      <span className={`flex h-7 w-7 shrink-0 max-[359px]:h-6 max-[359px]:w-6 items-center justify-center rounded-full border-2 text-sm font-bold ${
                        state === 'current' ? (uiTone === 'themed' ? `border-transparent ${LOOK_CLASS.activeStep}` : 'border-transparent bg-brand-700 text-white') : state === 'done' ? 'border-transparent bg-green-700 text-white' : 'border-gray-500 bg-white text-ink'
                      }`}>
                        {state === 'done' ? <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} /> : idx + 1}
                      </span>
                      <span className={`hidden ${steps.length > 4 && state !== 'current' ? 'min-[1360px]:block' : 'sm:block'} ${state === 'current' ? 'font-bold underline underline-offset-4' : 'font-medium'}`}>{s.label}</span>
                    </button>
                  )
                })
              })()}
            </nav>
          )}
        />

        <div className={cn(sidePreview && 'grid grid-cols-[minmax(0,1fr)_16.5rem] items-start gap-4 min-[1360px]:grid-cols-[minmax(0,1fr)_23rem]')}>
        <div className="flex min-w-0 flex-col gap-3">
        {/* A newer measurement than the one this quote was built from: offered, never applied by itself. */}
        {newerMeasurement && roofingOr(orgProfile, true, false) && (
          <div className="mb-4 rounded-ui border-2 border-amber-400 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3" data-testid="newer-measurement">
            <div className="text-base text-ink">
              <p className="font-semibold">Newer measurement ({Number(newerMeasurement.total_squares || 0).toFixed(1)} sq)</p>
              <p className="text-sm text-gray-700">This quote uses {baseSquares > 0 ? `${baseSquares.toFixed(1)} sq` : 'its saved numbers'}. Nothing changes unless you tap Use it.</p>
            </div>
            <button
              type="button"
              onClick={() => {
                const nr = Number(newerMeasurement.ridges_lf || 0)
                const nh = Number(newerMeasurement.hips_lf || 0)
                dismissUndos() // an Undo from before the new measurement would bring back old quantities
                setLineItems((prev) => rebaseCapLines(prev, {
                  cap: ridgeHipCapOrderSummary({ ridges_lf: nr, hips_lf: nh }),
                  ridgesLf: nr,
                  hipsLf: nh,
                  ridgeName: RIDGE_CAP_LINE_NAME,
                  hipName: HIP_CAP_LINE_NAME,
                  ridgeLfPerBundle: RIDGE_CAP_LF_PER_BUNDLE,
                  hipLfPerBundle: HIP_CAP_LF_PER_BUNDLE,
                }))
                // A cap line the old drawing had no lengths for is added by the auto-cap step from the new drawing.
                capLineItemsInjectedRef.current = false
                setMeasurementData(newerMeasurement)
                setSavedProposalSquares(null)
                setChosenMeasurementId(String(newerMeasurement.id))
                setNewerMeasurement(null)
                toast('Squares updated from the newer measurement. Check line quantities, then save.') // roofing-ok: this card shows for the roofing profile only (roofingOr)
              }}
              className="min-h-[44px] px-5 rounded-ui border border-gray-400 bg-white text-base font-semibold text-ink"
            >
              Use it
            </button>
          </div>
        )}

        {/* Measurement Summary Banner */}
        {measurementData && roofingOr(orgProfile, true, false) && step > 1 && (
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-ui-sm" data-testid="measurement-banner">
            {[
              { l: bannerSquares.withWaste ? rw('Squares w/ waste', 'Area w/ waste') : rw('Squares', 'Area'), v: squaresOn ? bannerSquares.value || urlSquares : null },
              { l: 'Area', v: measurementData.total_area_sqft ? `${Math.round(measurementData.total_area_sqft).toLocaleString('en-US')} sq ft` : null },
              { l: 'Pitch', v: measurementData.predominant_pitch },
              { l: 'Sections', v: measurementData.facet_count },
            ].filter((f) => f.v).map((f) => (
              <div key={f.l} className="flex items-baseline gap-1.5 whitespace-nowrap">
                <dt className="text-ink-muted">{f.l}</dt>
                <dd className="font-semibold tabular-nums text-ink">{f.v}</dd>
              </div>
            ))}
          </dl>
        )}
        {step > 1 && <SoldOverCheck check={soldOver} />}
        {measurementData && roofingOr(orgProfile, true, false) && step === 1 && (
          <Card className="p-4" data-testid="measurement-banner">
            <h3 className="text-base font-semibold">{rw('Roof Measurement Loaded', 'Measurement Loaded')}</h3>
            <p className="text-sm text-gray-700">{measurementData.address_text}</p>
            <div className={`mt-2 grid gap-2 sm:flex sm:gap-10 ${squaresOn ? 'grid-cols-4' : 'grid-cols-3'}`}>
              {[
                ...(squaresOn ? [{ v: bannerSquares.value || urlSquares, l: bannerSquares.withWaste ? rw('Squares w/ waste', 'Area w/ waste') : rw('Squares', 'Area') }] : []),
                { v: measurementData.total_area_sqft?.toLocaleString() || '-', l: 'Sq Ft' },
                { v: measurementData.predominant_pitch || '-', l: 'Pitch' },
                { v: measurementData.facet_count || '-', l: 'Sections' },
              ].map((f) => (
                <div key={f.l} className="min-w-0">
                  <div className="text-xl font-bold tabular-nums">{f.v}</div>
                  <div className="text-sm text-gray-700">{f.l}</div>
                </div>
              ))}
            </div>
            {squaresOn && bannerSquares.detail && <p className="mt-1 text-sm text-gray-700">{bannerSquares.detail}</p>}
          </Card>
        )}

        {/* Step 1: Customer Info */}
        {step === 1 && (
          <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-4 sm:p-5">
            <h2 className="mb-2 text-ui-section font-semibold text-ink">Customer Information</h2>
            {/* Enter in any box continues once everything needed is there (the browser never submits a form with no button of its own from several boxes, so it has a hidden one). */}
            <form ref={customerRef} noValidate onSubmit={(e) => { e.preventDefault(); if (missingCustomer.length === 0) setStep(simple ? 5 : squaresOn ? 2 : 3) }} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
              <Field label="Customer name *" error={touched.name && !form.customer_name?.trim() ? 'This is needed' : null}>
                {(f) => <Input {...f} type="text" required onBlur={leave('name')} value={form.customer_name} onChange={(e) => setForm(prev => ({ ...prev, customer_name: e.target.value }))} placeholder="John Smith" />}
              </Field>
              <Field label="Phone *" error={touched.phone && !form.customer_phone?.trim() ? 'This is needed' : null}>
                {(f) => <Input {...f} type="tel" required onFocus={() => setPhoneFocus(true)} onBlur={() => { setPhoneFocus(false); leave('phone')() }} value={phoneFocus || !form.customer_phone ? form.customer_phone : formatPhone(form.customer_phone)} onChange={(e) => setForm(prev => ({ ...prev, customer_phone: e.target.value }))} placeholder="(555) 123-4567" />}
              </Field>
              <Field label={squaresOn ? 'Email *' : `Email (optional, to email the ${pwLower})`} error={touched.email && squaresOn && !form.customer_email?.trim() ? 'This is needed' : null}>
                {(f) => <Input {...f} type="email" required={squaresOn} onBlur={leave('email')} value={form.customer_email} onChange={(e) => setForm(prev => ({ ...prev, customer_email: e.target.value }))} placeholder="john@example.com" />}
              </Field>
              <Field label={`${pw} title`}>
                {(f) => <Input {...f} type="text" value={form.title} onChange={(e) => setForm(prev => ({ ...prev, title: e.target.value }))} placeholder={simple ? pw : roofingOr(orgProfile, ROOFING_PROPOSAL_TITLE, pw)} />}
              </Field>
              <div className="sm:col-span-2" onBlur={leave('address')}>
                <Field label="Property address *" error={touched.address && !form.customer_address?.trim() ? 'This is needed' : null}>
                  {(f) => (
                    <AddressAutocomplete
                      id={f.id}
                      mode="full"
                      autoComplete="street-address"
                      value={form.customer_address}
                      onChange={(v) => setForm(prev => ({ ...prev, customer_address: v }))}
                      className={inputClass}
                      placeholder="Start typing the address"
                      required
                    />
                  )}
                </Field>
              </div>

              {priceLists.length > 1 && (
                <Field label="Price list" hint={`Prices come from this list.${priceLock?.on ? ' You can change a line’s price on the Items step.' : ''}`} className="sm:col-span-2">
                  {(f) => (
                    <Select {...f} value={priceListId ?? ''} onChange={(e) => void switchPriceList(e.target.value)}>
                      {priceLists.map((l) => (
                        <option key={l.id} value={l.id}>{l.name}{l.is_default ? ' (standard)' : ''}</option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
            </form>
          </div>
        )}

        {/* Step 2: Waste Factor */}
        {step === 2 && squaresOn && (
          <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-4 sm:p-5">
            <h2 className="mb-2 text-ui-section font-semibold text-ink">Material Waste Factor</h2>
            <p className="text-ui-sm text-ink mb-3">
              Add a waste percentage to account for cuts, overlaps, and material waste. Industry standard is typically 10-15%.
            </p>

            {/* Base Measurement Display */}
            <div className="mb-4 rounded-box bg-inset p-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
                <div>
                  <p className="text-sm text-gray-700 mb-1">Measured Area</p>
                  <p className="text-2xl font-bold text-gray-900">{baseSquares.toFixed(1)}</p>
                  <p className="text-sm text-gray-600">{rw('squares', 'area units')}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-700 mb-1">Waste Factor</p>
                  <p className="text-2xl font-bold text-ink">+{effectiveWastePercent}%</p>
                  <p className="text-sm text-gray-600">{wasteSquares.toFixed(1)} {rw('squares', 'area units')}</p>
                </div>
                <div className="">
                  <p className="text-sm text-gray-700 mb-1">Total Material</p>
                  <p className="text-2xl font-bold text-ink">{totalSquaresWithWaste.toFixed(1)}</p>
                  <p className="text-sm text-gray-600">{rw('squares needed', 'area units needed')}</p>
                </div>
                <div className="">
                  <p className="text-sm text-gray-700 mb-1">Total Sq Ft</p>
                  <p className="text-2xl font-bold text-gray-700">{Math.round(totalSquaresWithWaste * 100).toLocaleString('en-US')}</p>
                  <p className="text-sm text-gray-600">{rw('square feet', 'sq ft')}</p>
                </div>
              </div>
            </div>

            {/* Waste Percentage Selector */}
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-3">Select Waste Percentage</label>
              <div className="grid grid-cols-5 gap-2">
                {[5, 10, 12, 15, 20].map((percent) => (
                  <button
                    key={percent}
                    onClick={() => {
                      setWastePercent(percent)
                      setSavedProposalWastePercent(null)
                    }}
                    className={`min-h-tap rounded-ui font-semibold border-2 transition-all ${
                      effectiveWastePercent === percent
                        ? 'bg-brand-50 text-ink border-brand-700 ring-2 ring-brand-700'
                        : 'bg-white text-gray-700 border-gray-300 hover:border-brand-600'
                    }`}
                  >
                    {percent}%
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Waste Input */}
            <div className="mb-4">
              <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Or enter custom percentage</label>
              <div className="flex items-center gap-3">
                <Input
                  type="number"
                  min="0"
                  max="50"
                  step="0.5"
                  value={wastePercent}
                  onChange={(e) => {
                    setWastePercent(parseFloat(e.target.value) || 0)
                    setSavedProposalWastePercent(null)
                  }}
                  className={cn(NUMBER_BOX, 'w-28')}
                />
                <span className="text-gray-700 font-medium">%</span>
              </div>
            </div>

            <button type="button" aria-expanded={showMaterials} onClick={() => setShowMaterials((v) => !v)} className="flex min-h-tap w-full items-center justify-between rounded-ui border border-gray-300 px-4 text-base font-semibold text-ink sm:hidden">
              <span>Material order · {roundedBundles + totalCapBundles} bundles</span>
              <ChevronDown aria-hidden="true" className={`h-5 w-5 shrink-0 ${showMaterials ? 'rotate-180' : ''}`} />
            </button>
            <div className={showMaterials ? 'mt-3 sm:mt-0' : 'hidden sm:block'}>
            {/* Visual Breakdown */}
            <div className="rounded-box border border-surface-line bg-inset p-4">
              <h3 className="text-sm font-semibold text-gray-700 mb-4">Material Breakdown</h3>
              <div className="space-y-3">
                <div className="flex justify-between items-center text-gray-700">
                  <span>Recommended order (bundle-rounded)</span>
                  <span className="font-semibold">{recommendedOrderSquares} {rw('squares', 'area units')}</span>
                </div>
                <div className="text-sm text-gray-700">
                  {roundedBundles} bundles ({BUNDLES_PER_SQUARE} {rw('bundles/square', 'bundles/unit')}), rounded up from {rawBundleCount.toFixed(2)} bundles.
                </div>
              </div>
            </div>

            {/* Materials to Order — full bundle breakdown including cap shingles */}
            <div className="mt-4 rounded-box border border-surface-line bg-inset p-4 text-ink" data-testid="materials-to-order">
              <h3 className="text-sm font-semibold text-gray-700 mb-4">Materials to Order</h3>
              <div className="space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <p className="font-semibold text-ink">{FIELD_SHINGLE_LINE_NAME}</p>
                    <p className="text-sm text-gray-700">{baseSquares.toFixed(2)} sq + {effectiveWastePercent}% waste</p>
                  </div>
                  <p className="text-lg font-bold text-ink">{roundedBundles} bundles</p>
                </div>

                {capOrder && capOrder.ridgeCapSq > 0 && (
                  <div className="flex justify-between items-start border-t border-gray-200 pt-3">
                    <div>
                      <p className="font-semibold text-ink">{RIDGE_CAP_LINE_NAME}</p>
                      <p className="text-sm text-gray-700 font-medium">{rw('Order separately — cap squares, not field LF', 'Order separately — cap units, not field LF')}</p>
                      <p className="text-sm text-gray-700">
                        {capOrder.ridgeCapSq.toFixed(2)} sq ({ridgesLf} LF measured · {ridgeCapBundles} bundles @ {RIDGE_CAP_LF_PER_BUNDLE} LF)
                      </p>
                    </div>
                    <p className="text-lg font-bold text-ink">{capOrder.ridgeCapSq.toFixed(2)} sq</p>
                  </div>
                )}

                {capOrder && capOrder.hipCapSq > 0 && (
                  <div className="flex justify-between items-start border-t border-gray-200 pt-3">
                    <div>
                      <p className="font-semibold text-ink">{HIP_CAP_LINE_NAME}</p>
                      <p className="text-sm text-gray-700 font-medium">{rw('Order separately — cap squares, not field LF', 'Order separately — cap units, not field LF')}</p>
                      <p className="text-sm text-gray-700">
                        {capOrder.hipCapSq.toFixed(2)} sq ({hipsLf} LF measured · {hipCapBundles} bundles @ {HIP_CAP_LF_PER_BUNDLE} LF)
                      </p>
                    </div>
                    <p className="text-lg font-bold text-ink">{capOrder.hipCapSq.toFixed(2)} sq</p>
                  </div>
                )}

                <div className="border-t border-gray-500 pt-3 flex justify-between items-center">
                  <p className="font-bold text-ink text-base">Total Bundles to Order</p>
                  <p className="text-2xl font-black text-ink">{roundedBundles + totalCapBundles}</p>
                </div>
              </div>
            </div>
            </div>
          </div>
        )}

        {/* Step 3: Roofing Type Selection */}
        {step === 3 && (
          <div className="flex flex-col gap-3">
            <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-4 sm:p-5">
              <h2 className="mb-2 text-ui-section font-semibold text-ink">{rw('Select Roofing Type', 'Select Service Type')}</h2>
              <p className="mb-3 hidden text-ui-sm text-ink sm:block">{rw('Choose the type of roofing material for this project. Pricing will be calculated based on your selection.', 'Choose the service type for this project. Pricing will be calculated based on your selection.')}</p>

              {roofingTypes.length === 0 ? (
                <div className="text-center py-12 border-2 border-dashed border-gray-200 rounded-box">
                  <svg className="w-12 h-12 mx-auto text-gray-400 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                  </svg>
                  <p className="text-gray-700 mb-2">{rw('No roofing types configured', 'No service types configured')}</p>
                  <p className="text-sm text-gray-600">{rw('Ask your admin to set up roofing types in Admin → Pricing & Costs', 'Ask your admin to set up service types in Admin → Pricing & Costs')}</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {roofingTypes.map((type) => (
                    <button
                      key={type.id}
                      onClick={() => {
                        console.log('Roofing type selected:', type.name, 'price_per_square:', type.price_per_square, 'totalSquaresWithWaste:', totalSquaresWithWaste)
                        setNoRoof(false)
                        setBaseRemoved(false)
                        if (noRoof) setForm(prev => (prev.title === pw ? { ...prev, title: ROOFING_PROPOSAL_TITLE } : prev))
                        setSelectedRoofingType(type)
                        setForm(prev => ({ ...prev, roofing_type_id: type.id }))
                        // Update warranty info if the type has default warranty text
                        if (type.default_warranty_text) {
                          setForm(prev => ({ ...prev, warranty_info: type.default_warranty_text || prev.warranty_info }))
                        }
                        // Auto-populate line items based on roofing type (using total with waste)
                        if (totalSquaresWithWaste > 0) {
                          const newLineItem = buildRoofingLineItem(type)
                          console.log('Creating line item:', totalSquaresWithWaste, 'squares x $', type.price_per_square, '= $', newLineItem.line_total, '(recommended order:', recommendedOrderSquares, 'sq)')
                          // Replace any existing roofing line items
                          setLineItems(prev => [newLineItem, ...keepLinesWhenRoofingTypeChanges(prev)])
                        } else {
                          console.log('No squares available, not creating line item')
                        }
                      }}
                      className={`relative flex flex-col items-start rounded-box border-2 p-4 text-left transition-all ${
                        selectedRoofingType?.id === type.id
                          ? 'border-brand-700 bg-brand-50 ring-2 ring-brand-700'
                          : 'border-gray-200 hover:border-brand-200 hover:bg-gray-50'
                      }`}
                    >
                      <div 
                        className="w-10 h-10 rounded-ui flex items-center justify-center mb-3"
                        style={{ backgroundColor: type.color + '20' }}
                      >
                        <svg 
                          className="w-6 h-6" 
                          fill="none" 
                          stroke={type.color} 
                          viewBox="0 0 24 24"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                        </svg>
                      </div>
                      <h3 className="text-lg font-semibold text-gray-900 mb-1 pr-8">
                        {type.name}
                      </h3>
                      {type.description && (
                        <p className="text-sm text-gray-700 mb-3 line-clamp-2">{type.description}</p>
                      )}
                      <div className="flex items-baseline gap-1">
                        <span className="text-2xl font-bold text-ink">
                          {formatUnitPrice((type.price_per_square || 0))}
                        </span>
                        <span className="text-sm text-gray-600">/square</span>
                      </div>
                      {(type.default_warranty_years || type.is_default) ? (
                        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-700">
                          {type.default_warranty_years ? <span>{type.default_warranty_years} year warranty</span> : null}
                          {type.is_default && <span className="rounded-full bg-gray-100 px-2 py-0.5 font-medium text-ink">Default</span>}
                        </p>
                      ) : null}
                      {selectedRoofingType?.id === type.id && (
                        <div className="absolute top-3 right-3">
                          <svg className="w-6 h-6 text-brand-700" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
                          </svg>
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {roofingTypes.length > 0 && squaresOn && (!editingProposalId || openedNoRoof) && totalSquaresWithWaste > 0 && (
                <button
                  type="button"
                  aria-pressed={noRoof}
                  onClick={chooseNoRoof}
                  className={`mt-4 min-h-tap w-full rounded-ui border-2 px-4 text-left text-base font-semibold text-ink ${noRoof ? 'border-brand-700 bg-brand-50' : 'border-gray-300 bg-white hover:bg-gray-50'}`}
                >
                  {rw('No roof on this quote (gutters or siding only)', 'None of these: add-ons only')}
                </button>
              )}

              {/* Show calculated price if roofing type selected and measurement available */}
              {selectedRoofingType && totalSquaresWithWaste > 0 && (
                <div className="mt-4 rounded-box border border-surface-line bg-inset p-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-gray-700">Estimated Base Price</p>
                      <p className="text-sm text-gray-700">
                        {totalSquaresWithWaste.toFixed(1)} {rw('squares (incl.', 'area units (incl.')} {effectiveWastePercent}% waste) × {formatUnitPrice((selectedRoofingType?.price_per_square || 0))}/sq
                      </p>
                    </div>
                    <p className="text-2xl font-bold text-ink">
                      {formatMoney((totalSquaresWithWaste * (selectedRoofingType?.price_per_square || 0)))}
                    </p>
                  </div>
                </div>
              )}

              {/* Tear-off Question - shown after roofing type is selected */}
              {selectedRoofingType && (
                <div className="mt-4 rounded-box border border-amber-200 bg-amber-50 p-4">
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">{rw('Is this a tear-off job?', 'Does existing material need removal?')}</h3>
                  <p className="text-sm text-gray-600 mb-4">
                    {rw('Does the existing roof need to be removed before installing the new roof?', 'Does existing material need to be removed before the new work?')}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <button
                      onClick={() => {
                        setIsTearOff(true)
                        // Filter adders that are tear-off related
                        const tearOffAdders = adders.filter(a => 
                          a.name.toLowerCase().includes('tear') || 
                          a.name.toLowerCase().includes('removal') ||
                          a.adder_category?.toLowerCase() === 'tear-off' ||
                          a.adder_category?.toLowerCase() === 'tearoff'
                        )
                        setTearOffOptions(tearOffAdders)
                      }}
                      className={`flex-1 min-w-0 min-h-[44px] rounded-ui px-3 py-2 font-semibold border-2 transition-all ${
                        isTearOff === true
                          ? 'bg-brand-50 text-ink border-brand-700 ring-2 ring-brand-700'
                          : 'bg-white text-gray-700 border-gray-300 hover:border-amber-400'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-2">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                        {rw('Yes, Tear-off Required', 'Yes, Removal Required')}
                      </div>
                    </button>
                    <button
                      onClick={() => {
                        setIsTearOff(false)
                        setSelectedTearOff(null)
                        setTearOffOptions([])
                      }}
                      className={`flex-1 min-w-0 min-h-[44px] rounded-ui px-3 py-2 font-semibold border-2 transition-all ${
                        isTearOff === false
                          ? 'bg-brand-50 text-ink border-brand-700 ring-2 ring-brand-700'
                          : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-2">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                        No, Overlay/New
                      </div>
                    </button>
                  </div>

                  {/* Tear-off Options - shown when tear-off is selected */}
                  {isTearOff === true && tearOffOptions.length > 0 && (
                    <div className="mt-6">
                      <h4 className="text-sm font-medium text-gray-700 mb-3">{rw('Select Tear-off Option:', 'Select Removal Option:')}</h4>
                      <div className="space-y-2">
                        {tearOffOptions.map((option) => (
                          <button
                            key={option.id}
                            onClick={() => setSelectedTearOff(option)}
                            className={`w-full rounded-ui border-2 px-4 py-2 text-left transition-all ${
                              selectedTearOff?.id === option.id
                                ? 'bg-brand-50 border-brand-700 ring-2 ring-brand-700'
                                : 'bg-white border-gray-200 hover:border-amber-300'
                            }`}
                          >
                            <div className="flex justify-between items-center">
                              <div>
                                <p className="font-medium text-gray-900">{option.name}</p>
                                <p className="text-sm text-gray-700">
                                  {formatUnitPrice((option.unit_price || 0))} / {option.unit}
                                </p>
                              </div>
                              {selectedTearOff?.id === option.id && (
                                <svg className="w-6 h-6 text-brand-700" fill="currentColor" viewBox="0 0 24 24">
                                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
                                </svg>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Message when no tear-off options are configured */}
                  {isTearOff === true && tearOffOptions.length === 0 && (
                    <div className="mt-4 p-4 bg-white rounded-ui border border-amber-200">
                      <p className="text-sm text-amber-700">
                        <strong>Note:</strong> {rw('No tear-off options are configured. You can add tear-off line items manually in the next step, or ask your admin to create tear-off adders in Admin → Proposal Settings → Adders.', 'No removal options are configured. You can add removal line items manually in the next step, or ask your admin to create removal items in Admin → ' + t(orgProfile, 'proposalSettings') + ' → ' + t(orgProfile, 'addOns') + '.')}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Step 4: Line Items / Pricing */}
        {step === 4 && (
          <div className="flex flex-col gap-3">
            <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-4 sm:p-5">
              <h2 data-step-heading tabIndex={-1} className="mb-2 text-ui-section font-semibold text-ink">Project Items</h2>

              {/* Admin/Ops view - can see and edit line items */}
              {['admin', 'operations'].includes(userRole) ? (
                <>
                  <QuoteLines label="Project items" rows={lineItems.filter(isBase).map((l) => lineRow(l, isBase, true))} total={listTotal('Items subtotal', isBase)} />
                  {lineItems.some((l) => isBase(l) && !l.auto_kind) ? null : <p className="py-4 text-ink">No items added yet</p>}
                  {pricebookItems.length > 0 ? addRow(pricebookItems, false) : roofingTypes.length > 0 && !withoutRoof ? null : (
                    // Only when nothing can price the job here: with a roofing type on the quote, the type is the price and no price-book item is needed.
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="no-price-items">
                      <p className="text-ui-sm text-ink">{withoutRoof ? 'No roof on this quote. Add the other work on the next step. ' : ''}Your price book has no items for this step.</p> {/* roofing-ok: "No roof" exists only on the roofing profile's squares step */}
                      {withoutRoof ? <Button type="button" variant="secondary" onClick={() => setStep(5)}>{rw('Go to Add-ons', `Go to ${t(orgProfile, 'addOns')}`)}</Button> : null}
                      {canEditProposalSettings(userRole) ? <Button asChild variant="secondary"><Link href={PRICE_BOOK_HREF}>Add price book items</Link></Button> : null}
                    </div>
                  )}
                </>
              ) : (
                /* Sales Rep view - only sees total, not line items */
                <div className="flex flex-col gap-3">
                  <div className="rounded-box border border-surface-line bg-inset p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <h3 className="text-lg font-semibold text-gray-900">Base Project Price</h3>
                        <p className="text-sm text-gray-700 mt-1">
                          {baseSquares > 0 ? (
                            <>Based on {baseSquares.toFixed(1)} {rw('squares', 'area units')}</>
                          ) : (
                            <>Calculated from measurement data</>
                          )}
                        </p>
                      </div>
                      <div className="sm:text-right">
                        <p className="text-3xl font-bold text-ink">
                          {formatMoney(lineItems.filter(i => !i.is_adder).reduce((sum, i) => sum + (i.line_total || 0), 0))}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-4 bg-gray-50 rounded-ui">
                    <p className="text-sm text-gray-600">
                      <strong>Note:</strong> {rw("The base price is automatically calculated from the roof measurement and your company's pricing. You can add optional upgrades on the next step.", "The base price is automatically calculated from the measurement and your company's pricing. You can add optional upgrades on the next step.")}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Step 5: Adders */}
        {step === 5 && (
          <div className="flex flex-col gap-3">
            <Card className="p-4 sm:p-5">
              <h2 data-step-heading tabIndex={-1} className={cn('mb-2 text-ui-section font-semibold text-ink', simple && 'max-sm:sr-only')}>{simple ? 'Items' : rw('Add-Ons & Upgrades', `${t(orgProfile, 'addOns')} & Upgrades`)}</h2>
              {!simple && <p className="mb-2 text-ui-sm text-ink">{orgFeatures.quoteApproval ? `The customer’s online ${pwLower} names each of these, and they can check the optional ones.` : `${rw('Add-ons', t(orgProfile, 'addOns'))} will not be itemized for the customer: they see one total.`}</p>}

              {listMoved && (
                <div className="mb-4 rounded-ui border border-amber-300 bg-amber-50 p-3 text-base text-[#2c2c2a]" data-testid="list-moved" role="status">
                  <p className="font-semibold">Prices changed for this builder — check before sending.</p>
                  {listMoved.unmatched.length > 0 && <p className="mt-1">Not on their price list, kept at the old price: {listMoved.unmatched.join(', ')}.</p>}
                </div>
              )}
              {scratch && !resolvedOpportunityId && (
                <p className="mb-4 rounded-ui border border-amber-300 bg-amber-50 p-3 text-base font-medium text-[#2c2c2a]" data-testid="scratch-banner" role="status">
                  This isn&apos;t saved. Price it here; tap Save as {pwLower} to keep it.
                </p>
              )}
              <div data-testid="chosen-lines">
                <QuoteLines label={simple ? 'On this quote' : rw('Selected Add-Ons', `Selected ${t(orgProfile, 'addOns')}`)} rows={lineItems.filter(isChosen).map((l) => lineRow(l, isChosen))} total={listTotal(simple ? 'Items subtotal' : rw('Add-ons subtotal', `${t(orgProfile, 'addOns')} subtotal`), isChosen)} />
              </div>
              {simple || listItems.length > 0 ? addRow(listItems, simple) : null}
            </Card>

            <div ref={listRef} className="scroll-mt-4"><Card className={cn('p-4 sm:p-5', !quickPricingOn && !simple && adders.length === 0 && 'py-2')}>
              <h2 className="text-ui-section font-semibold text-ink">{simple ? 'Pick from your price list' : rw('Add-on price list', `${t(orgProfile, 'addOns')} price list`)}</h2>
              <p className="mb-3 text-ui-sm text-ink">{simple ? 'Tap an item to add it, then set the amount on its line.' : 'Tap one to add it.'}</p>
              {quickPricingOn && (
                <QuickPricing
                  items={simpleItems}
                  lines={lineItems}
                  categoryLabel={priceListCategoryLabel}
                  saleCents={Math.round((totals.afterDiscount || 0) * 100)}
                  showCosts={quoteMargin !== null}
                  staffOpen={staffOpen}
                  canEditPricebook={canEditProposalSettings(userRole)}
                  problems={scratch ? [] : [
                    ...(!form.customer_name?.trim() ? [{ key: 'name', label: 'Customer name is missing', onFix: () => setStep(1) }] : []),
                    ...(!form.customer_phone?.trim() ? [{ key: 'phone', label: 'Phone number is missing', onFix: () => setStep(1) }] : []),
                    ...(!form.customer_address?.trim() ? [{ key: 'address', label: 'Property address or lot number is missing', onFix: () => setStep(1) }] : []),
                  ]}
                  onSetQty={(i, q) => setItemQuantity(i as PricebookItem, q)}
                  onChooseSize={(i) => openQuantityBox(i as PricebookItem)}
                  tone={uiTone}
                />
              )}

              {/* Category filter */}
              {!quickPricingOn && <div className="mb-3 flex gap-2 overflow-x-auto">
                <button
                  onClick={() => setSelectedAdderCategory('all')}
                  aria-pressed={selectedAdderCategory === 'all'}
                  className={chip(selectedAdderCategory === 'all')}
                >
                  All
                </button>
                {(simple ? simpleCategories : orgProfile.pricebook.adderCategories).map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setSelectedAdderCategory(cat)}
                    aria-pressed={selectedAdderCategory === cat}
                    className={chip(selectedAdderCategory === cat)}
                  >
                    {simple ? priceListCategoryLabel(cat) : cat}
                  </button>
                ))}
              </div>}

              {/* Admin / operations set Taxable / Customer can choose on the base lines in step 4; everyone else gets the same switches here. */}
              {!simple && !['admin', 'operations'].includes(userRole) && lineItems.some((i) => !i.is_adder && !i.auto_kind) && ((taxRateIds !== null && salesTax?.enabled && !customerTaxExempt) || orgFeatures.quoteApproval) && (
                <div className="mb-6 rounded-ui border border-gray-200 p-4 text-[#2c2c2a]" data-testid="base-line-switches">
                  <h3 className="mb-2 font-medium">Main lines</h3>
                  {lineItems.filter((i) => !i.is_adder && !i.auto_kind).map((item) => (
                    <div key={item.id} className="border-t border-gray-200 py-1 first:border-t-0">
                      <p className="font-medium">{item.name}</p>
                      {lineSwitches(item)}
                    </div>
                  ))}
                </div>
              )}

              {/* Available adders (quick pricing lists them as rows above instead) */}
              <div className={quickPricingOn ? 'hidden' : 'grid grid-cols-1 gap-2 sm:grid-cols-2'}>
                {listItems
                  .filter(a => selectedAdderCategory === 'all' || (simple ? priceListCategoryLabel(a.adder_category || a.category).toLowerCase() === priceListCategoryLabel(selectedAdderCategory).toLowerCase() : a.adder_category === selectedAdderCategory))
                  .filter(a => !lineItems.find(li => li.pricebook_item_id === a.id))
                  .map((adder) => {
                    const isPercent = adder.price_type === 'percentage' || adder.unit === 'percent'
                    return (
                    <button
                      key={adder.id}
                      onClick={() => addLineItem(adder, undefined, true)}
                      className="flex min-h-tap items-center justify-between gap-3 rounded-ui border border-surface-line bg-surface px-3 py-2 text-left hover:bg-inset"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {adder.image_url && (
                          <img
                            src={adder.image_url}
                            alt=""
                            className="w-12 h-12 rounded-ui object-cover flex-shrink-0 border border-gray-200"
                          />
                        )}
                        <div className="min-w-0">
                        <p className="font-medium text-gray-900">{adder.name}</p>
                        <div className="flex items-center gap-2">
                          <p className="text-sm text-gray-700 first-letter:uppercase">{simple ? priceListCategoryLabel(adder.adder_category || adder.category) : (adder.adder_category || adder.category)}</p>
                          {needsQuantityInput(adder.unit) && !isPercent && (
                            <span className="whitespace-nowrap px-2 py-0.5 bg-amber-100 text-amber-700 text-sm font-medium rounded-full">
                              Qty required
                            </span>
                          )}
                          {readPriceOptions(adder.price_options).length > 0 && (
                            <span className="px-2 py-0.5 bg-amber-100 text-amber-700 text-sm font-medium rounded-full">
                              {readPriceOptions(adder.price_options).length} sizes
                            </span>
                          )}
                          {isPercent && (
                            <span className="px-2 py-0.5 bg-blue-100 text-blue-700 text-sm font-medium rounded-full">
                              % based
                            </span>
                          )}
                        </div>
                        </div>
                      </div>
                      <div className="text-right">
                        {isPercent ? (
                          <>
                            <p className="font-bold text-ink">{adder.unit_price}%</p>
                            <p className="text-sm text-gray-600">of project total</p>
                          </>
                        ) : (
                          <>
                            <p className="font-bold text-ink">{readPriceOptions(adder.price_options).length > 0 ? 'from ' : ''}{formatUnitPrice((adder.unit_price || 0))}</p>
                            <p className="text-sm text-gray-600">{perUnitPhrase(adder.unit)}</p>
                          </>
                        )}
                      </div>
                    </button>
                    )
                  })}
              </div>

              {!quickPricingOn && listItems.length === 0 && (
                <div className="text-center py-8 text-gray-700">
                  {simple ? 'Your price list has no items yet. Type a line above, or ask your admin to add price list items.' : rw('No add-ons available. Contact admin to add items.', 'Nothing available. Contact admin to add items.')}
                </div>
              )}
            </Card></div>


        {/* Recurring service (Service plans + Online quote approval): a plan template as a quote line; the plan is made when the customer approves. */}
        {orgFeatures.servicePlans && orgFeatures.quoteApproval && (planTemplates.length > 0 || recurringLines.length > 0) && (
          <Card className="p-4 sm:p-5">
          <fieldset data-testid="recurring-lines">
            <legend className="text-ui-section font-semibold text-ink">Recurring service</legend>
            <p className="mb-3 text-ui-sm text-ink">Not part of the total. The customer sees it separately, and a service plan starts when they approve.</p>
            {recurringLines.map((item) => {
              const tpl = planTemplates.find((t) => t.id === item.service_plan_template_id)
              return (
                <div key={item.id} className="mb-3 rounded-box border border-surface-line bg-surface p-3 text-base text-ink" data-testid="recurring-picked">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 font-semibold"><Check aria-hidden="true" className="h-5 w-5 shrink-0 text-brand-700" />{item.name}</div>
                      {tpl ? <div className="text-sm">{tpl.schedule}</div> : null}
                      {/* A package bills its start month in full (memberMonths), so the first payment is the start month. */}
                      {tpl?.package && item.plan_start_date ? <div className="text-sm">First payment: {monthYearLabel(item.plan_start_date)}</div> : null}
                    </div>
                    <button type="button" className="min-h-[44px] px-3 text-base font-semibold text-red-700 underline" onClick={() => setRecurringLines((prev) => prev.filter((li) => li.id !== item.id))}>Remove</button>
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="block text-sm">Price {tpl ? tpl.basisLabel : ''}
                      <Input type="number" inputMode="decimal" min="0" step="0.01" className={cn('mt-1', NUMBER_BOX)} value={item.unit_price || ''} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, unit_price: Number(e.target.value) || 0 } : li)))} />
                      {!(item.unit_price > 0) ? <span className="mt-1 block text-sm font-semibold text-red-700" data-testid="recurring-price-missing">Enter a price</span> : null}
                    </label>
                    <label className="block text-sm">Starts
                      <Input type="date" className="mt-1" value={item.plan_start_date ?? ''} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, plan_start_date: e.target.value || null } : li)))} />
                    </label>
                    <label className="block text-sm">Visit day (optional)
                      <Select className="mt-1" value={item.plan_weekday ?? ''} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, plan_weekday: e.target.value === '' ? null : Number(e.target.value) } : li)))}>
                        <option value="">Same as start date</option>
                        {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => <option key={d} value={i}>{d}</option>)}
                      </Select>
                    </label>
                  </div>
                  {priceLock?.on && tpl && tpl.defaultPrice != null && Math.round(item.unit_price * 100) !== Math.round(tpl.defaultPrice * 100) ? (
                    <label className="mt-2 block text-sm">Plan price is {formatMoney(tpl.defaultPrice)}. Why is it different?
                      <Input type="text" maxLength={300} className="mt-1" value={item.price_reason ?? ''} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, price_reason: e.target.value } : li)))} />
                    </label>
                  ) : null}
                  <div className="mt-1 flex flex-wrap items-center gap-x-4">
                    <label className="flex min-h-[44px] items-center gap-3">
                      <input type="checkbox" className="h-5 w-5" checked={item.is_optional === true} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, is_optional: e.target.checked, optional_default_on: e.target.checked ? li.optional_default_on === true : false } : li)))} />
                      <span>Optional</span>
                    </label>
                    {item.is_optional ? (
                      <label className="flex min-h-[44px] items-center gap-2 text-sm">
                        <input type="checkbox" className="h-5 w-5" checked={item.optional_default_on === true} onChange={(e) => setRecurringLines((prev) => prev.map((li) => (li.id === item.id ? { ...li, optional_default_on: e.target.checked } : li)))} />
                        <span>Starts checked</span>
                      </label>
                    ) : null}
                    {item.is_optional ? <p className="basis-full text-sm text-[#2c2c2a]">The customer sees a checkbox for this on their quote.</p> : null}
                  </div>
                </div>
              )
            })}
            {/* Packages as cards (the ONE PackageTile): Add puts it on the quote at its price, starting on the package default date. */}
            {planTemplates.some((t) => t.package && !recurringLines.some((l) => l.service_plan_template_id === t.id)) ? (
              <ul className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="builder-packages">
                {[...planTemplates].filter((t) => t.package && !recurringLines.some((l) => l.service_plan_template_id === t.id)).sort(byPackagePrice).map((t) => {
                  return (
                    <li key={t.id} className="flex flex-col">
                      <PackageTile pkg={t.package as PackageTileData}>
                        <button
                          type="button"
                          className="min-h-[44px] flex-1 rounded-ui border border-gray-400 bg-white px-4 text-base font-semibold text-ink disabled:bg-gray-200"
                          disabled={!(t.defaultPrice != null && t.defaultPrice > 0)}
                          onClick={() => {
                            if (t.defaultPrice == null || !(t.defaultPrice > 0)) return
                            const start = startDefaultFor(t, planStartDefaults)
                            setRecurringLines((prev) => (prev.some((l) => l.service_plan_template_id === t.id) ? prev : withOnlyPackage(prev, (id) => planTemplates.some((x) => x.id === id && x.package), packageQuoteLine(t, t.defaultPrice as number, start, crypto.randomUUID()) as LineItem)))
                          }}
                        >Add to quote</button>
                      </PackageTile>
                    </li>
                  )
                })}
              </ul>
            ) : null}
            {planTemplates.some((t) => !t.package) ? (
              <label className="block text-sm" data-testid="add-recurring">Add a recurring service
                <Select
                  aria-label="Plan template"
                  className="mt-1"
                  value=""
                  onChange={(e) => {
                    const t = planTemplates.find((x) => x.id === e.target.value)
                    if (!t) return
                    setRecurringLines((prev) => (prev.some((l) => l.service_plan_template_id === t.id) ? prev : [...prev, packageQuoteLine(t, t.defaultPrice != null && t.defaultPrice > 0 ? t.defaultPrice : 0, startDefaultFor(t, planStartDefaults), crypto.randomUUID())]))
                  }}
                >
                  <option value="">Choose a plan…</option>
                  {planTemplates.filter((t) => !t.package).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </label>
            ) : null}
          </fieldset>
          </Card>
        )}

            {quoteExtras?.trip && (() => {
              const trip = quoteExtras.trip
              const miles = quoteExtras.drivingMiles
              const due = tripChargeDue(miles, trip.minMiles)
              const onQuote = lineItems.some((l) => l.pricebook_item_id === trip.item.id)
              const fee = packageMoney(trip.item.unit_price)
              return (
                <section className="rounded-ui border border-gray-200 bg-white p-4 text-[#2c2c2a]" data-testid="trip-rule">
                  <h3 className="text-lg font-semibold">{trip.item.name} · {trip.minMiles}+ miles from office</h3>
                  <p className="mt-1 text-base font-medium" data-testid="trip-rule-status">
                    {miles === null ? `Distance unknown — add ${trip.item.name.toLowerCase()}?`
                      : due ? `${miles} driving miles · ${trip.item.name} ${fee}`
                      : `${miles} driving miles · no ${trip.item.name.toLowerCase()}`}
                  </p>
                  {miles === null && quoteExtras.straightLineMiles != null && <p className="mt-1 text-sm">About {quoteExtras.straightLineMiles} miles straight-line (roads are longer).</p>}
                  {onQuote ? (
                    <p className="mt-2 text-base">{trip.item.name} is on this {pw.toLowerCase()}.</p>
                  ) : (due || miles === null) && (
                    <button
                      type="button"
                      className="mt-2 min-h-[44px] w-full rounded-ui border border-surface-line bg-surface px-4 text-base font-semibold text-ink sm:w-auto"
                      onClick={() => addLineItem({ id: trip.item.id, name: trip.item.name, category: trip.item.category ?? 'General', unit: trip.item.unit, unit_price: trip.item.unit_price, is_adder: true, adder_category: null, visibility: 'all', show_to_customer: true, is_taxable: trip.item.is_taxable, description: trip.item.description }, 1)}
                    >Add {trip.item.name.toLowerCase()} ({fee})</button>
                  )}
                </section>
              )
            })()}
          </div>
        )}

        {/* Step 6: Review */}
        {step === 6 && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-5 lg:items-start lg:gap-6">
            <div className="min-w-0 max-lg:order-1 lg:col-span-3 lg:row-span-2">{previewNote ? <p className="mb-1.5 text-ui-sm text-ink-muted">Staff note: {previewNote}</p> : null}{preview()}</div>

            {/* Additional Options */}
            <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-4 sm:p-5 lg:col-span-2">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">{pw} Options</h3>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
                <div>
                  <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Discount</label>
                  <div className="flex gap-2">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-base font-semibold text-ink">
                      <span aria-hidden="true">$</span>
                    <DraftNumber value={form.discount_amount} onValue={(n) => setForm(prev => ({ ...prev, discount_amount: n, discount_percent: 0 }))} aria-label="Discount in dollars" className={cn(NUMBER_BOX, 'min-w-0 flex-1')} />
                    </label>
                    <span className="flex items-center text-ink">or</span>
                    <label className="flex items-center gap-2 text-base font-semibold text-ink">
                      <DraftNumber value={form.discount_percent} onValue={(n) => setForm(prev => ({ ...prev, discount_percent: n, discount_amount: 0 }))} aria-label="Discount percent" className={cn(NUMBER_BOX, 'w-20')} />
                      <span aria-hidden="true">%</span>
                    </label>
                  </div>
                </div>

                {/* Sales tax off: no rate box, unless this older quote really carries one. */}
                {taxRateIds === null ? (chargesTax || (savedQuote?.taxRate ?? 0) > 0) && (
                  <div>
                    <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Tax Rate (%)</label>
                    <Input
                      type="number"
                      step="0.01"
                      value={form.tax_rate}
                      onChange={(e) => setForm(prev => ({ ...prev, tax_rate: parseFloat(e.target.value) || 0 }))}
                      className={NUMBER_BOX}
                    />
                  </div>
                ) : (
                  <SalesTaxPicker
                    settings={salesTax}
                    selected={taxRateIds}
                    exempt={customerTaxExempt}
                    onChange={setTaxRateIds}
                  />
                )}

                <div className="sm:col-span-2 lg:col-span-1">
                  <label className="flex min-h-[44px] items-center gap-3">
                    <input
                      type="checkbox"
                      checked={form.financing_available}
                      onChange={(e) =>
                        setForm(prev => ({
                          ...prev,
                          financing_available: e.target.checked,
                          ...(e.target.checked ? {} : { financing_program_id: null }),
                        }))
                      }
                      className="w-5 h-5 rounded border-gray-300 text-brand-700"
                    />
                    <span className="font-medium text-gray-900">Offer Financing Option</span>
                  </label>
                </div>

                {form.financing_available && (
                  <>
                    {financingProgramsList.length > 0 && (
                      <div className="sm:col-span-2 lg:col-span-1">
                        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Financing program</label>
                        <Select
                          value={form.financing_program_id || ''}
                          onChange={(e) => {
                            const v = e.target.value
                            if (!v) {
                              setForm(prev => ({ ...prev, financing_program_id: null }))
                              return
                            }
                            const prog = financingProgramsList.find(x => x.id === v)
                            if (!prog) return
                            setForm(prev => ({
                              ...prev,
                              financing_program_id: prog.id,
                              financing_rate: prog.financing_rate,
                              financing_term_months: prog.term_months,
                            }))
                          }}
                          className="w-full"
                        >
                          <option value="">Custom (manual APR & term)</option>
                          {financingProgramsList.map((prog) => (
                            <option key={prog.id} value={prog.id}>
                              {prog.lender_name} — {prog.financing_rate}% APR, {prog.term_months} mo
                            </option>
                          ))}
                        </Select>
                      </div>
                    )}
                    <div>
                      <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Term (months)</label>
                      <Select
                        value={form.financing_term_months}
                        onChange={(e) => setForm(prev => ({ ...prev, financing_term_months: parseInt(e.target.value) }))}
                        className="w-full"
                      >
                        <option value={12}>12 months (1 year)</option>
                        <option value={24}>24 months (2 years)</option>
                        <option value={36}>36 months (3 years)</option>
                        <option value={48}>48 months (4 years)</option>
                        <option value={60}>60 months (5 years)</option>
                        <option value={72}>72 months (6 years)</option>
                        <option value={84}>84 months (7 years)</option>
                        <option value={120}>120 months (10 years)</option>
                        <option value={144}>144 months (12 years)</option>
                        <option value={180}>180 months (15 years)</option>
                        <option value={240}>240 months (20 years)</option>
                        <option value={300}>300 months (25 years)</option>
                      </Select>
                    </div>
                    <div>
                      <label className="mb-1.5 block text-ui-sm font-semibold text-ink">APR (%)</label>
                      <Input
                        type="number"
                        step="0.01"
                        value={form.financing_rate}
                        onChange={(e) => setForm(prev => ({ ...prev, financing_rate: parseFloat(e.target.value) || 0 }))}
                        className={NUMBER_BOX}
                      />
                    </div>
                  </>
                )}

                <div className="sm:col-span-2 lg:col-span-1">
                  <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Scope of Work</label>
                  <Textarea
                    value={form.scope_of_work}
                    onChange={(e) => setForm(prev => ({ ...prev, scope_of_work: e.target.value }))}
                    rows={4}
                    
                    placeholder="Describe the work to be performed..."
                  />
                </div>

                <div className="sm:col-span-2 lg:col-span-1">
                  <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Accent Color</label>
                  <div className="flex flex-wrap gap-2">
                    {Array.from(new Set([...quoteColors, '#059669', '#dc2626', '#7c3aed', '#0891b2', '#ea580c'])).map((color) => (
                      <button
                        key={color}
                        onClick={() => setForm(prev => ({ ...prev, accent_color: color }))}
                        type="button"
                        aria-label={color === quoteColors[0] ? 'Company color' : `Accent color ${color}`}
                        aria-pressed={form.accent_color.toLowerCase() === color}
                        className="flex h-11 w-11 items-center justify-center rounded-full border border-gray-400"
                        style={quoteHeaderStyle(color)}
                      >{form.accent_color.toLowerCase() === color ? <Check aria-hidden="true" className="h-5 w-5" /> : null}</button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Internal Breakdown - NOT shown to customer */}
            <details className="rounded-card border border-amber-200 bg-amber-50 px-4 py-2 max-lg:order-2 lg:col-span-2" data-testid="staff-breakdown">
              <summary className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
                <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                <h3 className="text-lg font-semibold text-ink">Internal Breakdown</h3>
                <span className="px-2 py-1 bg-amber-200 text-amber-800 text-sm font-medium rounded">Not shown to customer</span>
              </summary>
              
              <div className="mt-3 space-y-3">
                {/* Base Price */}
                <div className="flex justify-between py-2 border-b border-amber-200">
                  <span className="text-ink">Base Project Price</span>
                  <span className="font-medium text-ink">
                    {formatMoney(countedLineItems.filter(isBase).reduce((sum, i) => sum + shownLineCents(i, lineItems), 0) / 100)}
                  </span>
                </div>

                {/* Adders breakdown */}
                {lineItems.some(onAddOns) && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-ink">{rw('Add-Ons Included:', `${t(orgProfile, 'addOns')} Included:`)}</p>
                    {lineItems.filter(onAddOns).map((item) => {
                      const isPercent = isPercentageItem(item)
                      return (
                      <div key={item.id} className="flex justify-between text-sm pl-4">
                        <span className="text-ink">
                          {item.name} 
                          {isPercent ? ` (${item.unit_price}%)` : item.quantity > 1 ? ` (×${shownQty(item.quantity)})` : ''}
                          {isCountedLine(item) ? '' : ' · not in total'}
                        </span>
                        <span className="text-ink">{formatMoney(shownLineCents(item, lineItems) / 100)}</span>
                      </div>
                      )
                    })}
                    <div className="flex justify-between py-2 border-t border-amber-200">
                      <span className="text-ink">{rw('Total Add-Ons', `Total ${t(orgProfile, 'addOns')}`)}</span>
                      <span className="font-medium text-ink">
                        {formatMoney(countedLineItems.filter(onAddOns).reduce((sum, l) => sum + shownLineCents(l, lineItems), 0) / 100)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </details>
          </div>
        )}

        </div>
        {sidePreview ? (
          <aside aria-label="Customer preview" className={cn('sticky top-4 overflow-y-auto', marginBarOn ? 'max-h-[calc(100dvh-13rem)]' : 'max-h-[calc(100dvh-7.5rem)]')}>
            <p className="text-[15px] font-semibold text-ink">What the customer sees</p>
            <p className="mb-1.5 text-ui-sm text-ink-muted">{previewNote ? <>Staff note: {previewNote}</> : null}</p>
            {preview(true)}
          </aside>
        ) : null}
        </div>

        {/* Quantity Input Modal - for "each" and "linear foot" type items */}
        {quantityModalItem && (
          <div className="fixed inset-0 bg-black/50 flex items-end justify-center z-50 sm:items-center sm:p-4">
            <div role="dialog" aria-label="Quantity" className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl">
              <div className="border-b p-4 sm:p-6">
                <h2 className="text-xl font-bold text-gray-900">
                  {isPerSqftUnit(quantityModalItem.unit)
                    ? rw('Enter square feet', 'Enter area')
                    : quantityModalItem.unit?.toLowerCase() === 'lf' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear foot' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear feet'
                      ? 'Enter Total Linear Feet'
                      : 'Enter Quantity'}
                </h2>
                <p className="text-gray-700 text-sm mt-1">
                  {isPerSqftUnit(quantityModalItem.unit)
                    ? rw('Use the actual coverage area (e.g. siding). This is separate from roof squares.', 'Use the actual coverage area for this item.')
                    : quantityModalItem.unit?.toLowerCase() === 'lf' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear foot' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear feet'
                      ? 'Enter the total linear feet needed'
                      : `How many ${getUnitLabel(quantityModalItem.unit)} do you need?`}
                </p>
              </div>
              <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
                <div className="mb-4">
                  <div className="flex items-center justify-between mb-4 rounded-box bg-inset p-3">
                    <div>
                      <p className="font-medium text-gray-900">{quantityModalItem.name}</p>
                      <p className="text-sm text-gray-700">{simple ? priceListCategoryLabel(quantityModalItem.category) : quantityModalItem.category}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-ink">{modalOptions.length > 0 && !quantityModalOption ? 'Pick a size' : `${formatUnitPrice(modalPrice)}`}</p>
                      <p className="text-sm text-gray-600">{perUnitPhrase(quantityModalItem.unit)}</p>
                    </div>
                  </div>

                  {modalOptions.length > 0 && (
                    <div className="mb-4" role="radiogroup" aria-label="Size">
                      <p className="block text-sm font-medium text-gray-700 mb-2">Size</p>
                      <div className="flex flex-col gap-2">
                        {modalOptions.map((o) => (
                          <button
                            key={o.key}
                            type="button"
                            role="radio"
                            aria-checked={quantityModalOption === o.key}
                            onClick={() => setQuantityModalOption(o.key)}
                            className={`flex min-h-tap items-center justify-between rounded-ui border-2 px-4 text-left text-base font-medium ${
                              quantityModalOption === o.key ? 'border-brand-700 bg-brand-50 text-gray-900' : 'border-gray-200 text-gray-900 hover:border-brand-200'
                            }`}
                          >
                            <span>{o.label}</span>
                            <span className="font-bold text-ink">{formatUnitPrice(o.price)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
                    {isPerSqftUnit(quantityModalItem.unit)
                      ? rw('Square feet', 'Area')
                      : `Quantity (${getUnitLabel(quantityModalItem.unit)})`}
                  </label>
                  {isPerSqftUnit(quantityModalItem.unit) ? (
                    <>
                      <Input
                        type="number"
                        min={0.01}
                        step={1}
                        value={quantityModalRaw}
                        onChange={(e) => setQuantityModalRaw(e.target.value)}
                        onBlur={() => {
                          const parsed = parseDraftFloat(quantityModalRaw, { fallback: 0.01 }) ?? 0.01
                          setQuantityModalNumber(Math.max(0.01, parsed))
                        }}
                        className="text-center text-ui-lg font-bold"
                      />
                      <div className="flex flex-wrap gap-2 mt-3">
                        {[100, 250, 500, 760, 1000, 1500, 2000].map((sq) => (
                          <button
                            key={sq}
                            type="button"
                            onClick={() => setQuantityModalNumber(sq)}
                            className={chip(quantityModalValue === sq)}
                          >
                            {sq}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setQuantityModalNumber(stepDown(quantityModalItem.unit, quantityModalValue))}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-xl font-bold text-ink hover:bg-inset"
                        >
                          −
                        </button>
                        <Input
                          type="number"
                          min={0.01}
                          step="any"
                          inputMode="decimal"
                          value={quantityModalRaw}
                          onChange={(e) => setQuantityModalRaw(e.target.value)}
                          onBlur={() => setQuantityModalNumber(typedQuantity(parseDraftFloat(quantityModalRaw)) || 1)}
                          className="min-w-0 flex-1 text-center text-ui-lg font-bold"
                        />
                        <button
                          type="button"
                          onClick={() => setQuantityModalNumber(quantityModalValue + unitStep(quantityModalItem.unit))}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-xl font-bold text-ink hover:bg-inset"
                        >
                          +
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-2 mt-3">
                        {(quantityModalItem.unit?.toLowerCase() === 'lf' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear foot' ||
                        quantityModalItem.unit?.toLowerCase() === 'linear feet'
                          ? [10, 25, 50, 75, 100, 150, 200, 250, 300]
                          : [1, 2, 4, 6, 8, 10, 12, 16, 20]
                        ).map((qty) => (
                          <button
                            key={qty}
                            type="button"
                            onClick={() => setQuantityModalNumber(qty)}
                            className={chip(quantityModalValue === qty)}
                          >
                            {qty}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {(modalBreaks.length > 0 || modalSmallOrder) && (
                  <div className="mb-4 p-3 bg-gray-50 rounded-ui text-sm text-gray-900" data-testid="item-price-rules-hint">
                    {modalBreaks.length > 0 && <p>Price breaks: {describeQuantityBreaks(modalBreaks, quantityModalItem.unit)}</p>}
                    {modalSmallOrder && (
                      <p className={modalBreaks.length > 0 ? 'mt-1' : ''}>
                        {modalSmallOrder.label} {formatMoney(modalSmallOrder.price)} is added automatically when the total is under {modalSmallOrder.belowQty} {getUnitLabel(quantityModalItem.unit)}
                        {quantityModalValue > 0 && quantityModalValue < modalSmallOrder.belowQty ? ' (it applies now)' : ''}.
                      </p>
                    )}
                  </div>
                )}

                {modalCoverage > 0 && (
                  <div className="mb-4 p-3 border border-gray-200 rounded-ui" data-testid="coverage-chips">
                    <p className="text-sm font-medium text-gray-900 mb-2">Know the area instead of the {getUnitLabel(quantityModalItem.unit)}?</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => setQuantityModalSqftOpen(true)} className="min-h-[44px] px-4 rounded-ui border border-gray-300 text-sm font-medium text-gray-900 hover:bg-gray-50">Type sq ft</button>
                      {orgFeatures.areaMeasure && (
                        <button type="button" disabled={quantityModalYard.state === 'loading'} onClick={() => void applyMeasuredYard()} className="min-h-[44px] px-4 rounded-ui border border-gray-300 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
                          {quantityModalYard.state === 'loading' ? 'Looking…' : 'Measure yard'}
                        </button>
                      )}
                    </div>
                    {(quantityModalSqftOpen || quantityModalSqftRaw !== '') && (
                      <label className="block mt-3 text-sm text-gray-900">Area in sq ft ({modalCoverage.toLocaleString()} sq ft {perUnitPhrase(quantityModalItem.unit)})
                        <Input
                          type="text"
                          inputMode="decimal"
                          aria-label="Area in sq ft"
                          value={quantityModalSqftRaw}
                          onChange={(e) => {
                            const raw = e.target.value
                            setQuantityModalSqftRaw(raw)
                            const n = parseDraftFloat(raw)
                            if (n !== null && n > 0) applySqftToQuantity(n)
                            else setQuantityModalSqft(null)
                          }}
                          className={cn('mt-1', NUMBER_BOX)}
                        />
                      </label>
                    )}
                    {modalWasteOn && (quantityModalSqftOpen || quantityModalSqftRaw !== '') && (
                      <label className="block mt-3 text-sm text-gray-900">Waste %
                        <Input
                          type="text"
                          inputMode="decimal"
                          aria-label="Waste percent"
                          data-testid="sod-waste"
                          value={quantityModalWasteRaw}
                          onChange={(e) => {
                            const raw = e.target.value
                            setQuantityModalWasteRaw(raw)
                            const w = parseDraftFloat(raw)
                            const waste = w !== null && w >= 0 && w <= 50 ? w : quoteExtras?.sodWastePercent ?? 0
                            const units = quantityModalSqft && quantityModalSqft > 0 ? unitsForArea(quantityModalSqft, modalCoverage, waste) : null
                            if (units !== null) setQuantityModalNumber(units)
                          }}
                          className={cn('mt-1', NUMBER_BOX)}
                        />
                      </label>
                    )}
                    {quantityModalSqft && quantityModalSqft > 0 && unitsForArea(quantityModalSqft, modalCoverage, modalWaste) === quantityModalValue && (
                      <p className="mt-2 text-sm font-medium text-gray-900">{quantityModalSqft.toLocaleString()} sq ft{modalWaste > 0 ? ` + ${modalWaste}% waste` : ''} → {quantityModalValue} {getUnitLabel(quantityModalItem.unit)}</p>
                    )}
                    {quantityModalYard.state === 'none' && <p className="mt-2 text-sm text-gray-900">No yard has been measured for this customer yet. Type the sq ft, or the {getUnitLabel(quantityModalItem.unit)} straight in the box above. A new build has no house on the map, so typing {getUnitLabel(quantityModalItem.unit)} is fine.</p>}
                    {quantityModalYard.state === 'off' && <p className="mt-2 text-sm text-gray-900">Measure yard is not turned on for your company.</p>}
                    {quantityModalYard.state === 'error' && <p className="mt-2 text-sm text-red-700">Could not look up the yard measurement. Try again, or type the sq ft.</p>}
                  </div>
                )}

                {/* Line total preview */}
                <div className="rounded-box border border-surface-line bg-inset p-3">
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Line Total</span>
                    <span className="text-2xl font-bold text-ink">
                      {formatMoney((modalPrice * quantityModalValue))}
                    </span>
                  </div>
                  <p className="text-sm text-gray-700 mt-1">
                    {quantityModalValue} × {formatUnitPrice(modalPrice)} {perUnitPhrase(quantityModalItem.unit)}
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-3 border-t p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:p-6">
                <button
                  onClick={() => { setQuantityModalItem(null); setQuantityModalOption(null); setQuantityModalNumber(1); }}
                  className={quietBtn}
                >
                  Cancel
                </button>
                <button
                  onClick={confirmQuantityAndAdd}
                  className={goldBtn}
                >
                  Add to {pw}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {scratchSheetOpen && (
        <FastStartSheet
          title={`Save as ${pwLower}`}
          actionLabel={`Save ${pwLower}`}
          onClose={() => setScratchSheetOpen(false)}
          onDone={(r) => { setScratchSheetOpen(false); void saveProposal(r) }}
        />
      )}
      {!marginBarOn && (
        <>
          <div aria-hidden="true" className="h-32" />
          <BottomBar nav inlineAt="never" className={ON_TAB_BAR}>{stepBar}</BottomBar>
        </>
      )}
      {quoteMargin && step !== 6 && (
        <>
          {/* The bar keeps room for its own measured height (QuoteMarginPanel's spacer). */}
          <QuoteMarginPanel
            footer={stepBar}
            lines={countedLineItems}
            itemsById={itemsById}
            saleCents={Math.round((totals.afterDiscount || 0) * 100)}
            targetPercent={quoteMargin.targetPercent}
            overheadCents={quoteMargin.overheadCents}
            sectionLabel={priceListCategoryLabel}
            tone={uiTone}
            staffOpen={staffOpen}
            onStaffOpenChange={setStaffOpen}
          />
        </>
      )}
    </div>
  )
}
