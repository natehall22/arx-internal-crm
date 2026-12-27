/**
 * The product's own name — the ONE place (owner decision, 2026-11-16: "ARX Capitol", no longer "ARX CRM").
 * It may appear only in staff-facing chrome and staff emails (login page, page title, system / briefing / statement emails
 * to staff). Customer-facing documents, emails and pages carry ONLY the company's own brand (lib/org-brand.ts), never this.
 */
export const PRODUCT_NAME = 'ARX Capitol'

/**
 * The name of the AI add-on (owner decision, 2026-12-22): the ONE place. Staff-facing only, like PRODUCT_NAME (the feature
 * switch, the AI connector's tool descriptions); customers never see it.
 */
export const AI_ADDON_NAME = 'The Gopher'

/*
 * The product's artwork: the ONE list (files in public/brand/capitol, as approved; never redrawn). Staff-only, like the
 * name: it shows only where no company is behind the page (the bare product address's sign-in pages) and on the platform
 * staff screen. Never on a page, document or email a customer or crew can get. Show the logo with components/ProductLogo.tsx.
 */
export const PRODUCT_LOGO = {
  /** For light backgrounds. */
  onLight: '/brand/capitol/arx-capitol-logo-black.svg',
  /** For dark backgrounds: gold mark, white name. */
  onDark: '/brand/capitol/arx-capitol-logo-gold-mark-on-dark.svg',
  width: 680,
  height: 101,
} as const

const ICON = '/brand/capitol/arx-capitol-favicon'
/** Browser-tab and home-screen icons, in the shape of Next's `metadata.icons`. */
export const PRODUCT_ICONS = {
  icon: [
    { url: `${ICON}.svg`, type: 'image/svg+xml' },
    ...[16, 32, 48].map((n) => ({ url: `${ICON}-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })),
  ],
  apple: [{ url: `${ICON}-180.png`, sizes: '180x180', type: 'image/png' }],
}
