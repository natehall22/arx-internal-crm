import { BarChart3, Briefcase, Calendar, CircleDollarSign, FileText, Filter, Hammer, LayoutGrid, MapPin, Receipt, TrendingUp, Trophy, Truck, Users, Wallet, type LucideIcon } from 'lucide-react'

import { cn } from '@/lib/cn'

const GREEN = 'bg-green-100 text-green-800'
const BLUE = 'bg-blue-100 text-blue-800'
const AMBER = 'bg-amber-100 text-amber-800'

/** A shortcut key or a number card key → its icon and tint. */
const ICONS: Record<string, [LucideIcon, string]> = {
  schedule: [Calendar, BLUE], jobs: [Hammer, AMBER], quotes: [FileText, GREEN], invoices: [Receipt, AMBER], customers: [Users, BLUE],
  lots: [LayoutGrid, GREEN], builders: [Briefcase, BLUE], pipeline: [Filter, GREEN], team: [Users, AMBER], reports: [BarChart3, BLUE],
  appointments: [Calendar, AMBER], canvass: [MapPin, GREEN], 'my-pay': [Wallet, GREEN], pricebook: [FileText, BLUE], sisu: [Trophy, AMBER],
  equipment: [Truck, BLUE], money: [CircleDollarSign, GREEN], margin: [TrendingUp, GREEN], count: [BarChart3, BLUE],
}

export function HomeIcon({ name, small = false }: { name: string; small?: boolean }) {
  const [Icon, tint] = ICONS[name] ?? [LayoutGrid, BLUE]
  return (
    <span aria-hidden="true" className={cn('inline-flex shrink-0 items-center justify-center rounded-ui', small ? 'h-7 w-7' : 'h-10 w-10', tint)}>
      <Icon className={small ? 'h-4 w-4' : 'h-5 w-5'} />
    </span>
  )
}
