import BackLink from '@/components/BackLink'

/**
 * The "back" link for every Settings sub-page (Settings hub = /admin): the shared BackLink with the hub as its parent.
 * `href`/`label` point a nested page at its real parent page instead (e.g. Email blasts → resend-today).
 */
export default function SettingsBackLink({ href = '/admin', label = 'Settings', tone = 'light', className }: { href?: string; label?: string; tone?: 'light' | 'dark'; className?: string }) {
  return <BackLink href={href} label={label} tone={tone} className={className} testId="settings-back-link" />
}
