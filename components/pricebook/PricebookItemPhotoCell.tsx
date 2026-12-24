'use client'

import { PhotoField } from '@/components/ui/photo-field'

interface Props {
  itemId: string
  itemName: string
  initialImageUrl: string | null
  canEdit: boolean
}

/** The price-book row's photo cell: the shared photo control (picker + drag and drop) in its 40px thumbnail layout. */
export default function PricebookItemPhotoCell({ itemId, itemName, initialImageUrl, canEdit }: Props) {
  return <PhotoField layout="thumb" stackOnPhone endpoint={`/api/admin/pricing/items/${itemId}/image`} name={itemName} imageUrl={initialImageUrl} canEdit={canEdit} />
}
