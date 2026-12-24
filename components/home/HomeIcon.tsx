import { AlertTriangle, BarChart3, Briefcase, Calendar, CircleDollarSign, FileText, Filter, Hammer, LayoutGrid, MapPin, Receipt, TrendingUp, Trophy, Truck, Users, Wallet, type LucideIcon } from 'lucide-react'

import { cn } from '@/lib/cn'

/** Money is gold; work, people and crews are sage (app/globals.css). */
const GOLD = 'home-chip-gold'
const SAGE = 'home-chip-sage'

/** A shortcut key or a number card's subject → its icon and tint. */
const ICONS: Record<string, [LucideIcon, string]> = {
  schedule: [Calendar, SAGE], jobs: [Hammer, SAGE], quotes: [FileText, GOLD], invoices: [Receipt, GOLD], customers: [Users, SAGE],
  lots: [LayoutGrid, SAGE], builders: [Briefcase, SAGE], pipeline: [Filter, SAGE], team: [Users, SAGE], reports: [BarChart3, SAGE],
  appointments: [Calendar, SAGE], canvass: [MapPin, SAGE], 'my-pay': [Wallet, GOLD], pricebook: [FileText, GOLD], sisu: [Trophy, SAGE],
  stuck: [AlertTriangle, GOLD], equipment: [Truck, SAGE], money: [CircleDollarSign, GOLD], margin: [TrendingUp, GOLD], count: [BarChart3, SAGE],
}

export function HomeIcon({ name }: { name: string }) {
  const [Icon, tint] = ICONS[name] ?? [LayoutGrid, SAGE]
  return (
    <span aria-hidden="true" className={cn('home-chip inline-flex h-10 w-10 shrink-0 items-center justify-center', tint)}>
      <Icon className="h-5 w-5" />
    </span>
  )
}
