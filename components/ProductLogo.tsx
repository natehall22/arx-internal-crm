import { PRODUCT_LOGO, PRODUCT_NAME } from '@/lib/product'

/**
 * The product's logo: the ONE place it is drawn. Staff-only (see lib/product.ts); a company's own mark is CompanyMark.
 * `surface="dark"`: a page that is always dark. `surface="page"`: follows the person's light / dark theme.
 */
export default function ProductLogo({ surface, className = 'h-8' }: { surface: 'dark' | 'page'; className?: string }) {
  const img = (src: string, show: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={PRODUCT_NAME} width={PRODUCT_LOGO.width} height={PRODUCT_LOGO.height} className={`w-auto max-w-full ${className} ${show}`.trim()} />
  )
  if (surface === 'dark') return img(PRODUCT_LOGO.onDark, '')
  // display:none also hides the other one from screen readers, so the name is read once.
  return (
    <>
      {img(PRODUCT_LOGO.onLight, '[html[data-theme=dark]_&]:hidden')}
      {img(PRODUCT_LOGO.onDark, 'hidden [html[data-theme=dark]_&]:block')}
    </>
  )
}
