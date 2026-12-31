import { Building2, Truck } from 'lucide-react'

import { Avatar } from '@/components/team/TeamList'
import type { DirectoryEntry } from '@/lib/directory'

/** A person shows initials; a crew or sub shows a truck, a company a building (the profile panel passes a person's Sisu photo). */
export function EntryAvatar({ entry, online, idle, size, photo }: { photo?: string | null; entry: DirectoryEntry; online: boolean; idle?: boolean; size: 'md' | 'xl' }) {
  const company = entry.kind === 'supplier' || (entry.kind === 'builder' && entry.id.split(':').length === 2)
  const Icon = entry.kind === 'crew' || entry.kind === 'sub' ? Truck : company ? Building2 : null
  return <Avatar name={entry.name} online={online} idle={idle} size={size} photo={photo} glyph={Icon ? <Icon aria-hidden className={size === 'xl' ? 'h-9 w-9' : 'h-5 w-5'} /> : undefined} />
}
