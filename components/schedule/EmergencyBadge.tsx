import { Badge } from '@/components/ui/badge'

/** The red Emergency badge (dark red text on a light red tint, bold: readable in sun). One look on every board and list. */
export function EmergencyBadge({ className = '' }: { className?: string }) {
  return (
    <Badge tone="danger" className={`shrink-0 border-red-700 font-bold ${className}`} data-testid="emergency-badge">
      Emergency
    </Badge>
  )
}
