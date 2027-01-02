'use client'

/**
 * The ONE place a proposal PDF is rendered in the browser: the proposal page's download and the History "View PDF" both call
 * `renderProposalPdfBlob` with the same snapshot shape (`ProposalPdfSnapshot`, saved by lib/proposal-snapshots.ts), so a
 * rebuilt PDF comes from the same renderer and the same data as the one that was shown. Images are paths / URLs in the
 * snapshot; they are fetched into base64 here, only for the render (react-pdf embeds them reliably that way).
 */
import { pdf } from '@react-pdf/renderer'

import ProposalPDFv2, { type ProposalPDFData } from '@/components/ProposalPDFv2'
import { inlineProposalImages } from '@/lib/proposal-pdf-images'
import type { ProposalPdfSnapshot } from '@/lib/proposal-snapshots'

async function imageUrlToBase64(url: string): Promise<string | null> {
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const blob = await response.blob()
    return await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(reader.result as string)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

export async function renderProposalPdfBlob(snapshot: ProposalPdfSnapshot): Promise<Blob> {
  const data = await inlineProposalImages(snapshot, { property: imageUrlToBase64, logo: imageUrlToBase64 })
  return pdf(<ProposalPDFv2 data={data as unknown as ProposalPDFData} theme={snapshot.theme} />).toBlob()
}
