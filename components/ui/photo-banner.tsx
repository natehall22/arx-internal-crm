import { cn } from '@/lib/cn'

/**
 * A card's one photo: full width, fixed 16:9 box (so nothing jumps while it loads), cropped to fill, alt text = the item's name.
 * Used on the settings plan / package cards, the customer quote page and the portal. Render it only when there IS a photo.
 */
export function PhotoBanner({ src, alt, className }: { src: string; alt: string; className?: string }) {
  return (
    <div className={cn('relative aspect-video w-full overflow-hidden bg-gray-100', className)}>
      <img src={src} alt={alt} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
    </div>
  )
}
