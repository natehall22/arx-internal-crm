// No 'use client': the browser download and the server's emailed copy (lib/quotes/email-proposal.ts) both render this.
import { Document, Page, Text, View, StyleSheet, Image } from '@react-pdf/renderer'
import { DEFAULT_ORG_BRAND } from '@/lib/org-brand'
import {
  formatProposalMoney,
  formatSelectedFinancingTerms,
  getProposalDisplayPricing,
  shouldShowSelectedFinancingPayment, visibleTaxRows } from '@/lib/proposal-pricing-visibility'

// ============================================================================
// DESIGN TOKEN SYSTEM
// ============================================================================

type Theme = 'dark' | 'print'

const tokens = {
  colors: {
    dark: {
      background: '#0F1012',
      cardBg: '#16181C',
      gold: '#C6A343',
      text: '#F3F4F6',
      textMuted: '#9CA3AF',
      border: '#2D2F33',
      accent: '#C6A343',
    },
    print: {
      background: '#FFFFFF',
      cardBg: '#F9FAFB',
      gold: '#C6A343',
      text: '#111827',
      textMuted: '#6B7280',
      border: '#E5E7EB',
      accent: '#111827',
    },
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
    xxl: 48,
  },
  fontSize: {
    xs: 8,
    sm: 9,
    base: 10,
    md: 11,
    lg: 14,
    xl: 18,
    xxl: 24,
    hero: 36,
  },
  borderRadius: {
    sm: 4,
    md: 8,
    lg: 12,
  },
}

// ============================================================================
// DATA INTERFACES
// ============================================================================

export interface ProposalPDFData {
  proposal: {
    id: string
    proposal_number: string
    customer_name: string
    customer_email?: string
    customer_phone?: string
    customer_address: string
    title: string
    status: string
    subtotal: number
    discount_amount: number
    discount_percent: number
    tax_rate: number
    tax_amount: number
    /** Sales tax snapshot (lib/sales-tax.ts); null/absent = legacy single rate. */
    tax_lines?: unknown
    tax_exempt?: boolean | null
    total: number
    show_only_total_investment?: boolean
    scope_of_work?: string
    created_at: string
  }
  /** Nothing was priced when this PDF was made: it says so on the cover and beside the price. Absent otherwise. */
  unpriced?: boolean
  lineItems: Array<{
    id: string
    category: string
    name: string
    unit: string
    quantity: number
    unit_price: number
    line_total: number
    is_adder: boolean
    show_to_customer?: boolean
  }>
  measurement?: {
    total_squares: number
    total_area_sqft: number
    predominant_pitch: string
    facet_count: number
    ridges_lf?: number
    eaves_lf?: number
    valleys_lf?: number
  }
  /** Words on the cover, process and why-us pages (lib/proposal-content.ts). Absent on a snapshot made before this existed = roofing, as it always printed. */
  content?: ProposalPdfContent
  company?: {
    name: string
    logo_url?: string
    /** Logo for dark backgrounds (the dark theme); the renderer swaps it into `logo_url`. */
    logo_dark_url?: string
    phone?: string
    email?: string
    address?: string
    website?: string
    /** Wordmark from the org brand (short name), used in "Why Homeowners Choose …". */
    short_name?: string
    /** Set only for a company with sales tax off: a zero tax row is not printed. A quote that carries tax still shows it. */
    sales_tax_off?: boolean
    /** True only for the original company (`orgs.original_brand`, via usesOriginalCompanyAssets). Warranty, financing and insurance copy below is that company's own and prints only for it. Absent on a snapshot made before this existed = printed, as it always did. */
    original?: boolean
  }
  rep?: {
    full_name: string
    email?: string
    phone?: string
  }
  photos?: {
    property?: string
  }
  inspectionNotes?: string[]
  /** Stored builder financing — only passed when a program/option was selected. */
  financing?: {
    monthly_payment: number
    term_months: number
    interest_rate?: number
  }
}

interface ProposalPDFProps {
  data: ProposalPDFData
  theme?: Theme
}

// ============================================================================
// STYLE FACTORY
// ============================================================================

const createStyles = (theme: Theme) => {
  const c = tokens.colors[theme]
  const s = tokens.spacing
  const f = tokens.fontSize
  const r = tokens.borderRadius

  return StyleSheet.create({
    // Base page
    page: {
      fontFamily: 'Helvetica',
      fontSize: f.base,
      backgroundColor: c.background,
      color: c.text,
      position: 'relative',
    },
    pageContent: {
      padding: s.xl,
      paddingBottom: 60,
    },

    // ========== COVER PAGE ==========
    coverPage: {
      flex: 1,
      padding: s.xxl,
      justifyContent: 'space-between',
      backgroundColor: c.background,
    },
    coverHeader: {
      alignItems: 'center',
      marginTop: s.xxl,
    },
    coverLogo: {
      // Fixed box + contain: a logo of any shape keeps its own aspect ratio.
      // (max-only sizing let react-pdf clamp each side separately, squashing wide logos.)
      width: 200,
      height: 70,
      objectFit: 'contain',
      marginBottom: s.lg,
    },
    coverLogoText: {
      fontSize: f.xl,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      letterSpacing: 3,
      textTransform: 'uppercase',
    },
    coverDivider: {
      width: 60,
      height: 2,
      backgroundColor: c.gold,
      marginTop: s.lg,
      marginBottom: s.lg,
    },
    coverTitle: {
      fontSize: f.hero,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      textAlign: 'center',
      marginTop: s.xxl,
    },
    // A long proposal title (free text in the builder) at hero size wraps past the cover page: smaller type keeps it on one sheet.
    coverTitleLong: {
      fontSize: f.xxl,
    },
    coverSubtitle: {
      fontSize: f.lg,
      color: c.textMuted,
      textAlign: 'center',
      marginTop: s.sm,
    },
    coverMiddle: {
      alignItems: 'center',
      marginTop: s.xxl,
    },
    coverPreparedFor: {
      fontSize: f.sm,
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 2,
      marginBottom: s.sm,
    },
    coverCustomerName: {
      fontSize: f.xxl,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      textAlign: 'center',
    },
    coverAddress: {
      fontSize: f.md,
      color: c.textMuted,
      textAlign: 'center',
      marginTop: s.xs,
    },
    coverFooter: {
      alignItems: 'center',
      marginBottom: s.xl,
    },
    coverRepInfo: {
      alignItems: 'center',
    },
    coverRepLabel: {
      fontSize: f.xs,
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 1,
      marginBottom: s.xs,
    },
    coverRepName: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    coverRepPhone: {
      fontSize: f.base,
      color: c.textMuted,
      marginTop: 2,
    },
    coverWebsite: {
      fontSize: f.sm,
      color: c.gold,
      marginTop: s.lg,
    },

    // ========== SECTION HEADERS ==========
    sectionHeader: {
      marginBottom: s.lg,
      paddingBottom: s.sm,
      borderBottomWidth: 2,
      borderBottomColor: c.gold,
    },
    sectionTitle: {
      fontSize: f.xl,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    sectionSubtitle: {
      fontSize: f.sm,
      color: c.textMuted,
      marginTop: 2,
    },

    // ========== INFO GRID ==========
    infoGrid: {
      flexDirection: 'row',
      gap: s.xl,
      marginBottom: s.lg,
    },
    infoColumn: {
      flex: 1,
    },
    infoLabel: {
      fontSize: f.xs,
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 1,
      marginBottom: 2,
    },
    infoValue: {
      fontSize: f.md,
      color: c.text,
      marginBottom: s.md,
    },

    // ========== STAT CARDS ==========
    statCardsRow: {
      flexDirection: 'row',
      gap: s.md,
      marginBottom: s.lg,
    },
    statCard: {
      flex: 1,
      backgroundColor: c.cardBg,
      borderRadius: r.md,
      padding: s.md,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: c.border,
    },
    statValue: {
      fontSize: f.xxl,
      fontFamily: 'Helvetica-Bold',
      color: c.gold,
    },
    statLabel: {
      fontSize: f.xs,
      color: c.textMuted,
      textTransform: 'uppercase',
      marginTop: s.xs,
    },

    // ========== PHOTO SECTIONS ==========
    heroImageBlock: {
      marginBottom: s.lg,
    },
    heroImage: {
      width: '100%',
      height: 180,
      objectFit: 'cover',
      borderRadius: r.md,
    },
    heroCaption: {
      fontSize: f.xs,
      color: c.textMuted,
      textAlign: 'center',
      marginTop: s.xs,
    },

    // ========== NOTES / BULLETS ==========
    bulletList: {
      marginBottom: s.lg,
    },
    bulletItem: {
      flexDirection: 'row',
      marginBottom: s.sm,
    },
    bulletDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: c.gold,
      marginRight: s.sm,
      marginTop: 4,
    },
    bulletText: {
      flex: 1,
      fontSize: f.base,
      color: c.text,
      lineHeight: 1.5,
    },

    // ========== PROCESS STEPS (Full Page Layout) ==========
    processPageContent: {
      flex: 1,
      padding: s.xl,
      paddingBottom: 60,
    },
    processGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: s.md,
      marginTop: s.lg,
    },
    processCard: {
      width: '48%',
      backgroundColor: c.cardBg,
      borderRadius: r.lg,
      padding: s.lg,
      borderWidth: 1,
      borderColor: c.border,
      minHeight: 140,
    },
    // Wordier steps (a company's own list, lib/proposal-content.ts caps): tighter cards so the page still holds them.
    processCardCompact: {
      padding: s.md,
      minHeight: 0,
    },

    stepTitleCompact: {
      fontSize: f.md,
    },

    stepDescriptionCompact: {
      fontSize: f.sm,
      lineHeight: 1.4,
    },
    processCardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: s.md,
    },
    stepNumber: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.gold,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: s.md,
    },
    stepNumberText: {
      fontSize: f.xl,
      fontFamily: 'Helvetica-Bold',
      color: theme === 'dark' ? '#0F1012' : '#FFFFFF',
    },
    stepTitle: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      flex: 1,
    },
    stepDescription: {
      fontSize: f.base,
      color: c.textMuted,
      lineHeight: 1.6,
    },
    processTagline: {
      textAlign: 'center',
      marginTop: s.xl,
      paddingTop: s.lg,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    processTaglineText: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.gold,
      marginBottom: s.xs,
    },
    processTaglineSubtext: {
      fontSize: f.sm,
      color: c.textMuted,
    },

    // ========== WARRANTY / WHY US ==========
    warrantyCard: {
      backgroundColor: c.cardBg,
      borderRadius: r.md,
      padding: s.lg,
      marginBottom: s.md,
      borderWidth: 1,
      borderColor: c.border,
    },
    warrantyTitle: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      marginBottom: s.sm,
    },
    warrantyItem: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: s.sm,
    },
    warrantyIcon: {
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: c.gold,
      marginRight: s.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    warrantyIconText: {
      fontSize: 10,
      color: theme === 'dark' ? '#0F1012' : '#FFFFFF',
    },
    warrantyText: {
      fontSize: f.base,
      color: c.text,
    },
    whyUsItem: {
      marginBottom: s.md,
    },
    whyUsHeadline: {
      fontSize: f.md,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      marginBottom: 2,
    },
    whyUsDescription: {
      fontSize: f.sm,
      color: c.textMuted,
      lineHeight: 1.4,
    },
    // More than five items or long ones (a company's own list): tighter rows so the Warranties & Why-us page still holds them.
    whyUsItemCompact: {
      marginBottom: s.sm,
    },
    whyUsHeadlineCompact: {
      fontSize: f.base,
      marginBottom: 1,
    },
    whyUsDescriptionCompact: {
      fontSize: f.xs,
      lineHeight: 1.3,
    },

    // ========== WAYS TO PAY ==========
    // 2x2 grid: side-by-side options read as equal choices, not a ranked list.
    waysToPayGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
    },
    waysToPayCard: {
      width: '48.5%',
      backgroundColor: c.cardBg,
      borderRadius: r.lg,
      padding: s.md,
      borderWidth: 1,
      borderColor: c.border,
      borderTopWidth: 4,
      borderTopColor: c.gold,
      marginBottom: s.md,
    },
    waysToPayTitle: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
      marginBottom: s.sm,
    },
    waysToPayBody: {
      fontSize: f.base,
      color: c.text,
      lineHeight: 1.6,
    },

    // ========== PRICING ==========
    pricingSection: {
      marginTop: s.lg,
    },
    pricingCard: {
      backgroundColor: c.cardBg,
      borderRadius: r.md,
      padding: s.lg,
      borderWidth: 1,
      borderColor: c.border,
    },
    pricingRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: s.sm,
    },
    pricingLabel: {
      fontSize: f.base,
      color: c.textMuted,
    },
    pricingValue: {
      fontSize: f.base,
      color: c.text,
    },
    pricingDivider: {
      height: 1,
      backgroundColor: c.border,
      marginVertical: s.md,
    },
    pricingTotal: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    pricingTotalLabel: {
      fontSize: f.lg,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    pricingTotalValue: {
      fontSize: f.xxl,
      fontFamily: 'Helvetica-Bold',
      color: c.gold,
    },
    financingBox: {
      backgroundColor: c.cardBg,
      borderRadius: r.md,
      padding: s.md,
      marginTop: s.lg,
      borderWidth: 1,
      borderColor: c.border,
    },
    financingTitle: {
      fontSize: f.sm,
      color: c.text,
      fontFamily: 'Helvetica-Bold',
      textTransform: 'uppercase',
      letterSpacing: 1,
      marginBottom: s.xs,
    },
    financingAmount: {
      fontSize: f.xl,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    financingTerms: {
      fontSize: f.xs,
      color: c.text,
      marginTop: 2,
    },
    financingNote: {
      fontSize: f.xs,
      color: c.text,
      marginTop: s.xs,
    },
    selectedPaymentBox: {
      padding: s.md,
      borderRadius: r.lg,
      borderWidth: 2,
      borderColor: c.gold,
      alignItems: 'center',
    },
    selectedPaymentLabel: {
      fontSize: f.sm,
      color: c.textMuted,
      marginBottom: s.xs,
    },
    selectedPaymentAmount: {
      fontSize: f.xl,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    selectedPaymentTerms: {
      fontSize: f.sm,
      color: c.text,
      marginTop: s.xs,
    },
    // ========== LINE ITEMS TABLE ==========
    table: {
      marginBottom: s.lg,
    },
    tableHeader: {
      flexDirection: 'row',
      backgroundColor: theme === 'dark' ? '#1E2328' : '#F3F4F6',
      padding: s.sm,
      borderRadius: r.sm,
      marginBottom: s.xs,
    },
    tableHeaderCell: {
      fontSize: f.xs,
      fontFamily: 'Helvetica-Bold',
      color: c.textMuted,
      textTransform: 'uppercase',
    },
    tableRow: {
      flexDirection: 'row',
      padding: s.sm,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    tableCell: {
      fontSize: f.sm,
      color: c.text,
    },
    tableCellBold: {
      fontSize: f.sm,
      fontFamily: 'Helvetica-Bold',
      color: c.text,
    },
    col1: { width: '50%' },
    col2: { width: '15%', textAlign: 'right' },
    col3: { width: '17%', textAlign: 'right' },
    col4: { width: '18%', textAlign: 'right' },
    // No per-line prices (content.linePrices === false): the description takes the price column's width.
    col1Wide: { width: '68%' },

    // ========== FOOTER ==========
    footer: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      padding: s.md,
      paddingHorizontal: s.xl,
      backgroundColor: c.cardBg,
      borderTopWidth: 1,
      borderTopColor: c.border,
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
    footerText: {
      fontSize: f.xs,
      color: c.textMuted,
    },

    // ========== DISCLAIMER ==========
    disclaimer: {
      marginTop: s.lg,
      padding: s.md,
      backgroundColor: c.cardBg,
      borderRadius: r.sm,
      borderWidth: 1,
      borderColor: c.border,
    },
    disclaimerText: {
      fontSize: f.xs,
      color: c.textMuted,
      fontStyle: 'italic',
      textAlign: 'center',
    },
  })
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

const formatCurrency = formatProposalMoney
const formatMonthlyPayment = formatProposalMoney

export type { SelectedProposalFinancing } from '@/lib/proposal-pricing-visibility'
export {
  formatSelectedFinancingTerms,
  shouldShowSelectedFinancingPayment,
} from '@/lib/proposal-pricing-visibility'
import { formatPhone } from '@/lib/format'
import { defaultProposalContent, fillCompanyToken, proposalAuthorizationNote, proposalCoverTitle, type ProposalPdfContent } from '@/lib/proposal-content'

const formatDate = (dateString: string) => {
  return new Date(dateString).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

// ============================================================================
// STATIC CONTENT
// ============================================================================

const warranties = [
  { text: '5-Year Workmanship Warranty' },
  { text: '1-Year No-Leak Guarantee' },
  { text: '25-Year Manufacturer Warranty' },
  { text: '6-Month Post-Installation Checkup' },
  { text: '12-Month Roof Inspection' },
]

export const WAYS_TO_PAY_TITLE = 'Ways to Pay'
export const WAYS_TO_PAY_SUBTITLE = 'One project, flexible ways to pay — choose what works for you'

// Listed as equal options, not steps: no ranking, no "most homeowners" framing.
export const waysToPayOptions = [
  {
    id: 'full',
    headline: 'Pay in full',
    body: 'Pay by cash or check. Simple, fast, and nothing to apply for.',
  },
  {
    id: 'financing',
    headline: 'Monthly payment plans',
    body: "Get your roof now and pay monthly over time if you qualify — including a 12-month no-payment option. No prepayment penalty, so pay it off early anytime.",
  },
  {
    id: 'insurance',
    headline: 'Insurance claim',
    body: "Storm damage? Your homeowner's insurance may help pay for your new roof. We document everything with photos and a written scope and walk you through the claim from start to finish.",
  },
  {
    id: 'combined',
    headline: 'Mix and match',
    body: "Use any combination. If insurance doesn't cover the whole project — your deductible or upgrades — pay the rest in full or with a payment plan.",
  },
] as const

export const WAYS_TO_PAY_CLOSING = 'Same Quality, However You Pay'
export const WAYS_TO_PAY_CLOSING_SUBTEXT =
  'Every option gets the same materials, the same crew standards, and the same final walkthrough.'

export const WAYS_TO_PAY_DISCLAIMER =
  'Financing through third-party lenders, subject to credit approval; exact terms come from the lender at application. Not a credit offer. How you pay does not change the Total Investment on the next page.'

/** Combined customer-facing Ways to Pay copy for compliance checks. */
export function getWaysToPayCustomerCopy(): string {
  return [
    WAYS_TO_PAY_TITLE,
    WAYS_TO_PAY_SUBTITLE,
    ...waysToPayOptions.flatMap((option) => [option.headline, option.body]),
    WAYS_TO_PAY_CLOSING,
    WAYS_TO_PAY_CLOSING_SUBTEXT,
    WAYS_TO_PAY_DISCLAIMER,
  ].join(' ')
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export const ProposalPDFv2 = ({ data, theme = 'print' }: ProposalPDFProps) => {
  const styles = createStyles(theme)
  const { proposal, lineItems, measurement, company, rep, photos, inspectionNotes, financing } = data
  // A snapshot from before the content was editable has none: it printed the roofing text and "ROOFING PROPOSAL".
  const legacy = !data.content
  const content: ProposalPdfContent = data.content ?? { ...defaultProposalContent('roofing'), proposalWord: 'Proposal' }
  // Company identity comes from the org row (lib/org-brand); the defaults only cover a missing company payload.
  const brandName = company?.name || DEFAULT_ORG_BRAND.name
  const brandShortName = company?.short_name || DEFAULT_ORG_BRAND.shortName
  const breakdown = getProposalDisplayPricing(proposal)
  const displayPricing = {
    ...breakdown,
    total: Number(proposal.total) > 0 ? Number(proposal.total) : breakdown.total,
  }
  const showSelectedPayment = shouldShowSelectedFinancingPayment(financing)

  // Roofing proposals list what is included without a dollar amount per line (the investment section still prints the total).
  const showLinePrices = content.linePrices !== false
  const isDiscountLine = (i: { line_total: number }) => Number(i.line_total) < 0

  // Selected add-ons (gutters, decking, ...) are part of the price, so they list with the rest of the scope.
  const visibleLineItems = [
    ...lineItems.filter(i => (content.listAllLines || i.show_to_customer) && !i.is_adder),
    ...lineItems.filter(i => (content.listAllLines || i.show_to_customer) && i.is_adder),
  ]

  // With prices off, a shown discount line still prints its amount (the customer sees the saving), so the column stays only then.
  const showTotalColumn = showLinePrices || visibleLineItems.some(isDiscountLine)

  // The warranties list, Ways to Pay page and insurance line are the original company's own promises: another company never prints them.
  const showOriginalCopy = company?.original !== false
  const totalPages = showOriginalCopy ? 7 : 6
  // A longer or wordier step list (a company's own) gets tighter cards so the Process page still holds it; today's six short steps keep the full layout.
  const denseProcess = content.processSteps.length > 6 || content.processSteps.some((st) => st.body.length > 110)
  const coverTitle = legacy ? 'ROOFING PROPOSAL' : proposalCoverTitle(proposal.title, content)
  const denseWhyUs = content.whyUsItems.length > 5 || content.whyUsItems.some((it) => it.body.length > 110)

  return (
    <Document>
      {/* ================================================================
          PAGE 1: COVER PAGE
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.coverPage}>
          {/* Header with Logo */}
          <View style={styles.coverHeader}>
            {data.unpriced ? <Text style={{ fontSize: 16, fontFamily: 'Helvetica-Bold', textAlign: 'center', marginBottom: 12 }}>Draft, not priced</Text> : null}
            {company?.logo_url ? (
              <Image src={company.logo_url} style={styles.coverLogo} />
            ) : (
              <Text style={styles.coverLogoText}>{brandName}</Text>
            )}
            <View style={styles.coverDivider} />
          </View>

          {/* Title */}
          <View style={styles.coverMiddle}>
            <Text style={coverTitle.length > 40 ? [styles.coverTitle, styles.coverTitleLong] : styles.coverTitle}>{coverTitle}</Text>
            {content.coverSubtitle ? <Text style={styles.coverSubtitle}>{fillCompanyToken(content.coverSubtitle, brandShortName)}</Text> : null}
            
            <View style={{ marginTop: tokens.spacing.xxl }}>
              <Text style={styles.coverPreparedFor}>Prepared For</Text>
              <Text style={styles.coverCustomerName}>{proposal.customer_name}</Text>
              <Text style={styles.coverAddress}>{proposal.customer_address}</Text>
            </View>
          </View>

          {/* Footer with Rep Info */}
          <View style={styles.coverFooter}>
            <View style={styles.coverRepInfo}>
              <Text style={styles.coverRepLabel}>Your Representative</Text>
              <Text style={styles.coverRepName}>{rep?.full_name || 'Sales Representative'}</Text>
              {rep?.phone && <Text style={styles.coverRepPhone}>{formatPhone(rep.phone)}</Text>}
            </View>
            {company?.website && (
              <Text style={styles.coverWebsite}>{company.website}</Text>
            )}
          </View>
        </View>
      </Page>

      {/* ================================================================
          PAGE 2: PROJECT DETAILS
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.pageContent}>
          {/* Section Header */}
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Project Details</Text>
            <Text style={styles.sectionSubtitle}>{measurement ? 'Property information and roof measurements' : content.detailsSubtitle}</Text>
          </View>

          {/* Property Info */}
          <View style={styles.infoGrid}>
            <View style={styles.infoColumn}>
              <Text style={styles.infoLabel}>Property Address</Text>
              <Text style={styles.infoValue}>{proposal.customer_address}</Text>
              
              <Text style={styles.infoLabel}>Customer</Text>
              <Text style={styles.infoValue}>{proposal.customer_name}</Text>
              
              {proposal.customer_phone && (
                <>
                  <Text style={styles.infoLabel}>Phone</Text>
                  <Text style={styles.infoValue}>{formatPhone(proposal.customer_phone)}</Text>
                </>
              )}
            </View>
            <View style={styles.infoColumn}>
              <Text style={styles.infoLabel}>Proposal Number</Text>
              <Text style={styles.infoValue}>{proposal.proposal_number}</Text>
              
              <Text style={styles.infoLabel}>Date</Text>
              <Text style={styles.infoValue}>{formatDate(proposal.created_at)}</Text>
              
              <Text style={styles.infoLabel}>Representative</Text>
              <Text style={styles.infoValue}>{rep?.full_name || 'N/A'}</Text>
            </View>
          </View>

          {/* Property Image */}
          {photos?.property && (
            <View style={styles.heroImageBlock}>
              <Image src={photos.property} style={styles.heroImage} />
              <Text style={styles.heroCaption}>Property Location</Text>
            </View>
          )}

          {/* Roof Measurements */}
          {measurement && (
            <>
              <View style={[styles.sectionHeader, { marginTop: tokens.spacing.lg }]}>
                <Text style={styles.sectionTitle}>Roof Measurements</Text>
              </View>
              <View style={styles.statCardsRow}>
                <View style={styles.statCard}>
                  <Text style={styles.statValue}>{measurement.total_squares?.toFixed(1) || '—'}</Text>
                  <Text style={styles.statLabel}>Squares</Text>
                </View>
                <View style={styles.statCard}>
                  <Text style={styles.statValue}>{measurement.total_area_sqft?.toLocaleString() || '—'}</Text>
                  <Text style={styles.statLabel}>Sq Ft</Text>
                </View>
                <View style={styles.statCard}>
                  <Text style={styles.statValue}>{measurement.predominant_pitch || '—'}</Text>
                  <Text style={styles.statLabel}>Pitch</Text>
                </View>
                <View style={styles.statCard}>
                  <Text style={styles.statValue}>{measurement.facet_count || '—'}</Text>
                  <Text style={styles.statLabel}>Sections</Text>
                </View>
              </View>
            </>
          )}
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page 2 of {totalPages}</Text>
        </View>
      </Page>

      {/* ================================================================
          PAGE 3: SCOPE OF WORK & INSPECTION NOTES
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.pageContent}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Scope of Work</Text>
            <Text style={styles.sectionSubtitle}>What we found and what we'll do</Text>
          </View>

          {/* Scope of Work */}
          {proposal.scope_of_work && (
            <View style={{ marginBottom: tokens.spacing.lg }}>
              <Text style={{ fontSize: tokens.fontSize.base, color: tokens.colors[theme].text, lineHeight: 1.6 }}>
                {proposal.scope_of_work}
              </Text>
            </View>
          )}

          {/* Inspection Notes */}
          {inspectionNotes && inspectionNotes.length > 0 && (
            <>
              <View style={[styles.sectionHeader, { marginTop: tokens.spacing.md }]}>
                <Text style={styles.sectionTitle}>{content.findingsTitle ?? 'Inspection Findings'}</Text>
              </View>
              <View style={styles.bulletList}>
                {inspectionNotes.map((note, index) => (
                  <View key={index} style={styles.bulletItem}>
                    <View style={styles.bulletDot} />
                    <Text style={styles.bulletText}>{note}</Text>
                  </View>
                ))}
              </View>
            </>
          )}

          {/* Line Items if showing to customer */}
          {visibleLineItems.length > 0 && (
            <>
              <View style={[styles.sectionHeader, { marginTop: tokens.spacing.md }]}>
                <Text style={styles.sectionTitle}>Project Includes</Text>
              </View>
              <View style={styles.table}>
                <View style={styles.tableHeader}>
                  <Text style={[styles.tableHeaderCell, showTotalColumn ? styles.col1 : styles.col1Wide]}>Description</Text>
                  <Text style={[styles.tableHeaderCell, styles.col2]}>Qty</Text>
                  <Text style={[styles.tableHeaderCell, styles.col3]}>Unit</Text>
                  {showTotalColumn && <Text style={[styles.tableHeaderCell, styles.col4]}>Total</Text>}
                </View>
                {visibleLineItems.map((item) => (
                  <View key={item.id} style={styles.tableRow}>
                    <Text style={[styles.tableCellBold, showTotalColumn ? styles.col1 : styles.col1Wide]}>{item.name}</Text>
                    {/* A percent line (Qty / Unit would be the rate) stays blank there when prices are off: the rate reveals the amount. */}
                    <Text style={[styles.tableCell, styles.col2]}>{!showLinePrices && item.unit === 'percent' ? '' : item.quantity}</Text>
                    <Text style={[styles.tableCell, styles.col3]}>{!showLinePrices && item.unit === 'percent' ? '' : item.unit}</Text>
                    {showTotalColumn && <Text style={[styles.tableCellBold, styles.col4]}>{showLinePrices || isDiscountLine(item) ? formatCurrency(item.line_total) : ''}</Text>}
                  </View>
                ))}
              </View>
            </>
          )}
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page 3 of {totalPages}</Text>
        </View>
      </Page>

      {/* ================================================================
          PAGE 4: THE PROCESS (Full Page Marketing Layout)
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.processPageContent}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{fillCompanyToken(content.processTitle, brandShortName)}</Text>
            <Text style={styles.sectionSubtitle}>{fillCompanyToken(content.processSubtitle, brandShortName)}</Text>
          </View>

          {/* 2x3 Grid of Process Cards */}
          <View style={styles.processGrid}>
            {content.processSteps.map((step, index) => (
              <View key={index} style={denseProcess ? [styles.processCard, styles.processCardCompact] : styles.processCard}>
                <View style={styles.processCardHeader}>
                  <View style={styles.stepNumber}>
                    <Text style={styles.stepNumberText}>{index + 1}</Text>
                  </View>
                  <Text style={denseProcess ? [styles.stepTitle, styles.stepTitleCompact] : styles.stepTitle}>{fillCompanyToken(step.title, brandShortName)}</Text>
                </View>
                <Text style={denseProcess ? [styles.stepDescription, styles.stepDescriptionCompact] : styles.stepDescription}>{fillCompanyToken(step.body, brandShortName)}</Text>
              </View>
            ))}
          </View>

          {/* Bottom Tagline */}
          <View style={styles.processTagline}>
            <Text style={styles.processTaglineText}>Professional Service, Start to Finish</Text>
            <Text style={styles.processTaglineSubtext}>
              Every project follows our proven process to ensure quality results and complete satisfaction.
            </Text>
          </View>
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page 4 of {totalPages}</Text>
        </View>
      </Page>

      {/* ================================================================
          PAGE 5: WARRANTIES & WHY US
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.pageContent}>
          {showOriginalCopy && (
            <>
          {/* Warranties */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Our Warranties</Text>
              <Text style={styles.sectionSubtitle}>Your investment is protected</Text>
            </View>

            <View style={styles.warrantyCard}>
              {warranties.map((warranty, index) => (
                <View key={index} style={styles.warrantyItem}>
                  <View style={styles.warrantyIcon}>
                    <Text style={styles.warrantyIconText}>✓</Text>
                  </View>
                  <Text style={styles.warrantyText}>{warranty.text}</Text>
                </View>
              ))}
            </View>
            </>
          )}

          {/* Why us */}
          <View style={showOriginalCopy ? [styles.sectionHeader, { marginTop: tokens.spacing.xl }] : styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{fillCompanyToken(content.whyUsTitle, brandShortName)}</Text>
          </View>

          {content.whyUsItems.map((point, index) => (
            <View key={index} style={denseWhyUs ? [styles.whyUsItem, styles.whyUsItemCompact] : styles.whyUsItem}>
              <Text style={denseWhyUs ? [styles.whyUsHeadline, styles.whyUsHeadlineCompact] : styles.whyUsHeadline}>{fillCompanyToken(point.title, brandShortName)}</Text>
              <Text style={denseWhyUs ? [styles.whyUsDescription, styles.whyUsDescriptionCompact] : styles.whyUsDescription}>{fillCompanyToken(point.body, brandShortName)}</Text>
            </View>
          ))}

          {/* Disclaimer */}
          {showOriginalCopy && (
            <View style={styles.disclaimer}>
              <Text style={styles.disclaimerText}>
                {`Insurance coverage decisions are made by the carrier. ${brandShortName} can assist throughout the process.`}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page 5 of {totalPages}</Text>
        </View>
      </Page>

      {showOriginalCopy && (
        <>
      {/* ================================================================
          PAGE 6: WAYS TO PAY
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.pageContent}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{WAYS_TO_PAY_TITLE}</Text>
            <Text style={styles.sectionSubtitle}>{WAYS_TO_PAY_SUBTITLE}</Text>
          </View>

          <View style={styles.waysToPayGrid}>
            {waysToPayOptions.map((option) => (
              <View key={option.id} style={styles.waysToPayCard}>
                <Text style={styles.waysToPayTitle}>{option.headline}</Text>
                <Text style={styles.waysToPayBody}>{option.body}</Text>
              </View>
            ))}
          </View>

          {showSelectedPayment && financing && (
            <View style={styles.selectedPaymentBox}>
              <Text style={styles.selectedPaymentLabel}>Your estimated payment plan</Text>
              <Text style={styles.selectedPaymentAmount}>
                {formatMonthlyPayment(financing.monthly_payment)}/month
              </Text>
              <Text style={styles.selectedPaymentTerms}>
                {formatSelectedFinancingTerms(financing)}, if you qualify
              </Text>
            </View>
          )}

          <View style={styles.processTagline}>
            <Text style={styles.processTaglineText}>{WAYS_TO_PAY_CLOSING}</Text>
            <Text style={styles.processTaglineSubtext}>{WAYS_TO_PAY_CLOSING_SUBTEXT}</Text>
          </View>

          <View style={styles.disclaimer}>
            <Text style={styles.disclaimerText}>{WAYS_TO_PAY_DISCLAIMER}</Text>
          </View>
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page 6 of {totalPages}</Text>
        </View>
      </Page>
        </>
      )}

      {/* ================================================================
          PAGE 7: YOUR INVESTMENT
          ================================================================ */}
      <Page size="LETTER" style={styles.page}>
        <View style={styles.pageContent}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Your Investment</Text>
            <Text style={styles.sectionSubtitle}>Project pricing</Text>
          </View>

          {data.unpriced ? <Text style={{ fontSize: 16, fontFamily: 'Helvetica-Bold', textAlign: 'center', marginBottom: 12 }}>Draft, not priced</Text> : null}

          {/* Pricing Card */}
          <View style={styles.pricingCard}>
            {/* The quote's own "total only" switch can hide more, never less, than the company's line-price setting. */}
            {!proposal.show_only_total_investment && !content.hideSubtotal && (
              <View style={styles.pricingRow}>
                <Text style={styles.pricingLabel}>Subtotal</Text>
                <Text style={styles.pricingValue}>{formatCurrency(displayPricing.subtotal)}</Text>
              </View>
            )}

            {!proposal.show_only_total_investment && displayPricing.discountAmount > 0 && (
              <View style={styles.pricingRow}>
                <Text style={styles.pricingLabel}>Discount</Text>
                <Text style={[styles.pricingValue, { color: '#22C55E' }]}>
                  -{formatCurrency(displayPricing.discountAmount)}
                </Text>
              </View>
            )}

            {!proposal.show_only_total_investment &&
              visibleTaxRows(displayPricing.taxLines, company?.sales_tax_off).map((row, i) => (
                <View key={`${i}-${row.label}`} style={styles.pricingRow}>
                  <Text style={styles.pricingLabel}>{row.label}</Text>
                  <Text style={styles.pricingValue}>{formatCurrency(row.amount)}</Text>
                </View>
              ))}

            {!proposal.show_only_total_investment && <View style={styles.pricingDivider} />}

            <View style={styles.pricingTotal}>
              <Text style={styles.pricingTotalLabel}>Total Investment</Text>
              <Text style={styles.pricingTotalValue}>{formatCurrency(displayPricing.total)}</Text>
            </View>
          </View>

          {showSelectedPayment && financing && (
            <View style={styles.financingBox}>
              <Text style={styles.financingTitle}>Estimated monthly payment</Text>
              <Text style={styles.financingAmount}>
                {formatMonthlyPayment(financing.monthly_payment)}/month
              </Text>
              <Text style={styles.financingTerms}>
                {formatSelectedFinancingTerms(financing)}
              </Text>
              <Text style={styles.financingNote}>
                If you qualify. Exact terms come from the lender at application.
              </Text>
            </View>
          )}

          <View style={styles.disclaimer}>
            <Text style={styles.disclaimerText}>
              {proposalAuthorizationNote(content)}
            </Text>
          </View>
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{brandName}</Text>
          <Text style={styles.footerText}>{proposal.proposal_number}</Text>
          <Text style={styles.footerText}>Page {totalPages} of {totalPages}</Text>
        </View>
      </Page>
    </Document>
  )
}

export default ProposalPDFv2
