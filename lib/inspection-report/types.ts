/**
 * Customer-facing roof inspection report — document model.
 *
 * The `doc` jsonb on inspection_reports holds everything about the report except the
 * photo bytes (storage) and photo rows (inspection_report_photos). Shape mirrors the
 * standalone ARX Roof Report Builder's serialized project so the PDF engine port
 * (lib/inspection-report/pdf.ts) renders identical output.
 */
import { contactPhone, type OrgBrand, resolveOrgBrand } from '@/lib/org-brand'
import { reportFooterContact, reportFooterLine } from './brand-copy'
import { todayYmd } from '@/lib/timezone'

export interface ReportInfoField {
  id: string
  label: string
  value: string
}

export interface ReportCover {
  heroPhotoId: string | null
  title: string
  subtitle: string
  infoFields: ReportInfoField[]
  note: string
  footerContact: string
}

export interface ReportSummaryBlock {
  id: string
  heading: string
  body: string
}

export interface ReportRequestItem {
  id: string
  subhead: string
  body: string
}

export interface ReportSummary {
  include: boolean
  headerLabel: string
  title: string
  blocks: ReportSummaryBlock[]
  requestTitle: string
  requestItems: ReportRequestItem[]
}

export interface ReportGuide {
  /** Append the two-page Homeowner's Guide (choosing a roofer / red flags & rights) to the PDF. */
  include: boolean
}

export interface ReportSection {
  id: string
  dividerTitle: string
  dividerSubtitle: string
  headerLabel: string
  photoIds: string[]
}

export interface ReportDoc {
  v: 1
  propertyAddressHeader: string
  footerLine: string
  cover: ReportCover
  summary: ReportSummary
  /** Optional on older docs; normalizeReportDoc always fills it (default: included). */
  guide?: ReportGuide
  sections: ReportSection[]
  /** photoId -> caption. Photo bytes/dimensions live in inspection_report_photos + storage. */
  captions: Record<string, string>
  /** photoId -> rotation in degrees (0/90/180/270), baked into the JPEG only at PDF export. */
  rotations: Record<string, number>
  unsorted: string[]
  /** photoId -> date taken, as the camera wrote it ("2026-12-31T10:22:05"). Never a place. */
  takenAt?: Record<string, string>
  /** photoId -> the saved PDF (its build time) that already existed when the photo was added, so is certainly not in it. */
  addedAfterPdf?: Record<string, string>
  /** New reports: the summary page is dated with the day the PDF is built. */
  dateOnBuild?: true
  /** The photos that get a full page each; the rest of the sorted ones go in the small-photo appendix. None = every photo full page. */
  starred?: string[]
  /** 'compact' = no divider pages. New reports; a report saved before keeps its pages until a photo is starred. */
  layout?: 'compact'
  /** photoId -> what the phone noticed: h = picture fingerprint (look-alikes), soft = looks blurry. */
  flags?: Record<string, { h?: string; soft?: boolean }>
}

export interface ReportPhotoMeta {
  id: string
  storage_path: string
  width: number | null
  height: number | null
  created_at: string
  /** signed URL, attached by the API when reading */
  url?: string | null
}

export const REPORT_BUCKET = 'inspection-reports'

/** Legacy seed subtitle — cleared on normalize so the cover does not show reinspection boilerplate. */
const LEGACY_COVER_SUBTITLE = 'Supplemental Inspection & Request for Reinspection'

const uid = () => Math.random().toString(36).slice(2, 10)

export interface SeedPrefill {
  ownerName?: string
  address?: string
  preparedBy?: string
  /** users.phone of the report's rep; blank → the company phone. */
  repPhone?: string | null
}

/**
 * Fresh report doc with the standard sections and neutral starting words, prefilled from CRM data.
 * `brand` (from getOrgBrand) + `prefill.repPhone` drive the footer lines; omitted → the defaults.
 * Seeded once: a stored doc keeps its footer (normalizeReportDoc only fills missing fields).
 */
export function seedReportDoc(prefill: SeedPrefill = {}, brand: OrgBrand = resolveOrgBrand(null)): ReportDoc {
  const phone = contactPhone(brand, prefill.repPhone)
  return {
    v: 1,
    propertyAddressHeader: prefill.address || '',
    footerLine: reportFooterLine(brand, phone),
    cover: {
      heroPhotoId: null,
      title: 'ROOF INSPECTION\nREPORT',
      subtitle: '',
      infoFields: [
        { id: uid(), label: 'Property Owner', value: prefill.ownerName || '' },
        { id: uid(), label: 'Property Address', value: prefill.address || '' },
        { id: uid(), label: 'Inspection Date', value: '' },
        { id: uid(), label: 'Prepared By', value: prefill.preparedBy || '' },
        { id: uid(), label: 'Insurance Carrier', value: '' },
        { id: uid(), label: 'Date of Loss', value: '' },
      ],
      note: 'Prepared for the homeowner.',
      footerContact: reportFooterContact(brand, phone),
    },
    // Starting words say what the report is and nothing about what is on the roof: findings are written or picked by a person.
    summary: {
      include: true,
      headerLabel: 'SUMMARY',
      title: 'Summary',
      blocks: [
        {
          id: uid(),
          heading: 'About this report',
          body: `${brand.name} performed a roof inspection. This report holds the photos taken, grouped by side of the home.`,
        },
        { id: uid(), heading: '', body: '' },
      ],
      requestTitle: '',
      requestItems: [{ id: uid(), subhead: '', body: '' }],
    },
    guide: { include: true },
    dateOnBuild: true,
    layout: 'compact',
    sections: [
      { id: uid(), dividerTitle: 'OVERVIEW', dividerSubtitle: '', headerLabel: 'OVERVIEW', photoIds: [] },
      { id: uid(), dividerTitle: 'FRONT', dividerSubtitle: '', headerLabel: 'FRONT', photoIds: [] },
      { id: uid(), dividerTitle: 'BACK', dividerSubtitle: '', headerLabel: 'BACK', photoIds: [] },
      { id: uid(), dividerTitle: 'LEFT SIDE', dividerSubtitle: '', headerLabel: 'LEFT SIDE', photoIds: [] },
      { id: uid(), dividerTitle: 'RIGHT SIDE', dividerSubtitle: '', headerLabel: 'RIGHT SIDE', photoIds: [] },
    ],
    captions: {},
    rotations: {},
    unsorted: [],
    takenAt: {},
  }
}

/**
 * Normalize a doc loaded from the DB against the seed shape, so older/partial docs
 * (or a bare '{}' default) never crash the builder or the PDF engine.
 */
export function normalizeReportDoc(raw: unknown, prefill: SeedPrefill = {}, brand?: OrgBrand): ReportDoc {
  const seed = seedReportDoc(prefill, brand)
  if (!raw || typeof raw !== 'object') return seed
  const o = raw as Partial<ReportDoc>
  if (!o.cover || !Array.isArray(o.sections)) return seed
  return {
    v: 1,
    propertyAddressHeader: typeof o.propertyAddressHeader === 'string' ? o.propertyAddressHeader : seed.propertyAddressHeader,
    footerLine: typeof o.footerLine === 'string' ? o.footerLine : seed.footerLine,
    cover: {
      heroPhotoId: o.cover.heroPhotoId ?? null,
      title: o.cover.title ?? seed.cover.title,
      subtitle:
        (o.cover.subtitle ?? seed.cover.subtitle) === LEGACY_COVER_SUBTITLE
          ? ''
          : (o.cover.subtitle ?? seed.cover.subtitle),
      infoFields: (Array.isArray(o.cover.infoFields) ? o.cover.infoFields : seed.cover.infoFields).map(
        (f) => ({
          ...f,
          label: f.label === 'Reinspection Date' ? 'Inspection Date' : f.label,
        })
      ),
      note: o.cover.note ?? seed.cover.note,
      footerContact: o.cover.footerContact ?? seed.cover.footerContact,
    },
    summary: o.summary && Array.isArray(o.summary.blocks)
      ? {
          include: o.summary.include !== false,
          headerLabel: o.summary.headerLabel ?? seed.summary.headerLabel,
          title: o.summary.title ?? seed.summary.title,
          blocks: o.summary.blocks,
          requestTitle: o.summary.requestTitle ?? seed.summary.requestTitle,
          requestItems: Array.isArray(o.summary.requestItems) ? o.summary.requestItems : seed.summary.requestItems,
        }
      : seed.summary,
    // Additive field: older docs (no `guide`) default to included, matching seed behavior.
    guide: { include: o.guide ? o.guide.include !== false : true },
    sections: o.sections.map((s) => ({
      id: s?.id || uid(),
      dividerTitle: s?.dividerTitle ?? '',
      dividerSubtitle: s?.dividerSubtitle ?? '',
      headerLabel: s?.headerLabel ?? '',
      photoIds: Array.isArray(s?.photoIds) ? s.photoIds : [],
    })),
    captions: o.captions && typeof o.captions === 'object' ? o.captions : {},
    rotations: o.rotations && typeof o.rotations === 'object' ? o.rotations : {},
    unsorted: Array.isArray(o.unsorted) ? o.unsorted : [],
    takenAt: o.takenAt && typeof o.takenAt === 'object' ? o.takenAt : {},
    ...(o.addedAfterPdf && typeof o.addedAfterPdf === 'object' ? { addedAfterPdf: o.addedAfterPdf } : {}),
    ...(o.dateOnBuild ? { dateOnBuild: true as const } : {}),
    // Added only when saved: a report from before them must open (and rebuild) as it was.
    ...(Array.isArray(o.starred) ? { starred: o.starred } : {}),
    ...(o.layout === 'compact' ? { layout: o.layout } : {}),
    ...(o.flags && typeof o.flags === 'object' ? { flags: o.flags } : {}),
  }
}

/** Roles allowed to create/edit reports — same field roles that can upload inspection photos. */
export const REPORT_EDIT_ROLES = new Set([
  'admin',
  'owner',
  'setter_manager',
  'regional_setter_manager',
  'sales_manager',
  'regional_manager',
  'rep',
  'sales_rep',
  'closer',
])

/** Per-job PDF filename: address slug + date, so a rep doing several houses gets distinct files. */
/** PDF file name; prefixed with the company short name (org brand). */
export function reportSlug(doc: ReportDoc, companyShortName: string, timeZone: string): string {
  const fld = (re: RegExp) =>
    ((doc.cover.infoFields.find((f) => re.test(f.label || '')) || { value: '' }).value || '')
      .split('\n')[0]
      .trim()
  const base =
    (doc.propertyAddressHeader || fld(/address/i) || fld(/owner|name/i) || 'Roof-Report')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'Roof-Report'
  return `${companyShortName}-${base}-${todayYmd(timeZone)}`
}

/** Original photos stay at least this long after the report's last change. */
export const REPORT_PHOTO_RETENTION_DAYS = 30

/** The newer layout: no divider pages, starred photos full size and the rest in an appendix. */
export const isCompact = (doc: Partial<ReportDoc>): boolean => doc.layout === 'compact' || !!doc.starred?.length

/** The photos the PDF's pages after the cover hold, in order. The older layout leaves the cover photo out of them. */
export function bodyPhotoIds(doc: Partial<ReportDoc>): string[] {
  const hero = doc.cover?.heroPhotoId ?? null
  const compact = isCompact(doc)
  return (doc.sections ?? []).flatMap((s) => s?.photoIds ?? []).filter((id) => compact || id !== hero)
}

/** The folder of a PDF says which saved version of the report it was built from ("" = not known; then its photos are never deleted). */
export const pdfVersionFolder = (docUpdatedAt: unknown): string => {
  const ms = typeof docUpdatedAt === 'string' ? Date.parse(docUpdatedAt) : NaN
  return Number.isFinite(ms) ? `v${ms}/` : ''
}

/**
 * Pure: which of a report's photos are certainly inside its saved PDF, so their originals may go. Unsure = kept. The PDF must be built from
 * exactly the report version saved now (its folder says which), and hold as many photos as that version's sections name: then it holds those
 * very photos (one short = one failed to load, and nobody knows which). A count alone proves nothing: one photo swapped for another is the
 * same count. "Unsorted" photos are never in the PDF; the cover photo is not in its count, so it stays.
 */
export function photosInSavedPdf<P extends { id: string }>(
  report: { doc: unknown; doc_updated_at: string | null; pdf_storage_path: string | null; pdf_photo_count: number | null },
  photos: readonly P[]
): P[] {
  const version = pdfVersionFolder(report.doc_updated_at)
  if (!version || !report.pdf_photo_count || !report.pdf_storage_path?.includes(`/pdf/${version}`)) return []
  const doc = (report.doc ?? {}) as Partial<ReportDoc>
  const placed = bodyPhotoIds(doc)
  if (placed.length !== report.pdf_photo_count) return []
  const inPdf = new Set(placed)
  // The cover photo's original stays, whatever page it is also on.
  return photos.filter((p) => inPdf.has(p.id) && p.id !== doc.cover?.heroPhotoId)
}

/** A page left open on an older version sends a doc without the newer fields: what is saved stays. */
export function keepUnsentFields(sent: object, next: ReportDoc, stored: unknown): ReportDoc {
  const before = (stored && typeof stored === 'object' ? stored : {}) as Partial<ReportDoc>
  const kept: ReportDoc = { ...next }
  if (!('takenAt' in sent) && before.takenAt) kept.takenAt = before.takenAt
  if (!('addedAfterPdf' in sent) && before.addedAfterPdf) kept.addedAfterPdf = before.addedAfterPdf
  if (!('dateOnBuild' in sent) && before.dateOnBuild) kept.dateOnBuild = true
  if (!('starred' in sent) && before.starred) kept.starred = before.starred
  if (!('layout' in sent) && before.layout) kept.layout = before.layout
  if (!('flags' in sent) && before.flags) kept.flags = before.flags
  return kept
}

/** Photos the report places (in a section or on the cover) that are no longer there to draw. */
export function goneFromReport(doc: ReportDoc, has: (photoId: string) => boolean): string[] {
  // "Unsorted" counts too: deleting a section moves its photos there.
  const placed = new Set([...doc.sections.flatMap((s) => s.photoIds), ...doc.unsorted])
  if (doc.cover.heroPhotoId) placed.add(doc.cover.heroPhotoId)
  return Array.from(placed).filter((id) => !has(id))
}

/** A saved PDF does not hold these: noted against its build time, so one that is later gone can be cleared. */
export function stampLeftOut<D extends Partial<ReportDoc>>(doc: D, leftOut: readonly string[], pdfGeneratedAt: string): D {
  return { ...doc, addedAfterPdf: { ...doc.addedAfterPdf, ...Object.fromEntries(leftOut.map((id) => [id, pdfGeneratedAt])) } }
}

/** Of the photos that are gone, those that were never in this saved PDF (added after it): safe to clear, the PDF loses nothing. */
export function neverInPdf(doc: ReportDoc, gone: readonly string[], pdfGeneratedAt: string): string[] {
  const at = Date.parse(pdfGeneratedAt)
  return gone.filter((id) => Date.parse(doc.addedAfterPdf?.[id] ?? '') === at)
}
