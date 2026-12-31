/**
 * A proposal snapshot holds its two pictures (property photo, company logo) as paths / URLs; react-pdf embeds them reliably only
 * as data. ONE rule for the browser render and the server render; only the way a picture is loaded differs.
 */
import type { ProposalPdfSnapshot } from '@/lib/proposal-snapshots'

export type ImageLoader = (url: string) => Promise<string | null>

export async function inlineProposalImages(snapshot: ProposalPdfSnapshot, load: { property: ImageLoader; logo: ImageLoader }): Promise<Record<string, any>> {
  const data = JSON.parse(JSON.stringify(snapshot.data)) as Record<string, any>
  const property = data.photos?.property
  if (typeof property === 'string' && property) {
    // The record never holds the Maps key: a satellite URL is stored without it and gets the browser key back here.
    const withKey = /^https:\/\/maps\.googleapis\.com\//.test(property) && !/[?&]key=/.test(property) ? `${property}&key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}` : property
    const b64 = await load.property(withKey)
    if (b64) data.photos.property = b64
    else if (data.photos) delete data.photos.property // skip the image rather than fail the PDF
  }
  // The dark theme prints on a dark page: use the logo made for dark backgrounds (the API sends the main logo's link when there is none).
  if (snapshot.theme === 'dark' && typeof data.company?.logo_dark_url === 'string' && data.company.logo_dark_url) data.company.logo_url = data.company.logo_dark_url
  if (data.company) delete data.company.logo_dark_url
  const logo = data.company?.logo_url
  if (typeof logo === 'string' && logo) {
    const b64 = await load.logo(logo)
    // A relative /api/org-logo URL would make react-pdf fail the whole render; drop the logo instead.
    if (b64) data.company.logo_url = b64
    else delete data.company.logo_url
  }
  return data
}
