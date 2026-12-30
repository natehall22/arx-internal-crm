'use client'

import { useState } from 'react'
import Link from 'next/link'

import PriceListPicker from '@/components/pricebook/PriceListPicker'
import { perUnitLabel, perUnitPhrase } from '@/lib/price-list'
import PricebookItemPhotoCell from '@/components/pricebook/PricebookItemPhotoCell'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'

/** One item as the screen shows it: only what is on screen leaves the server (never a cost). */
export type PricebookRow = {
  id: string
  category: string
  name: string
  description: string | null
  type: string
  unit: string
  price: string
  labor: boolean
  taxable: boolean
  imageUrl: string | null
}

/** Where items are added and changed (the price setup screen). */
const PRICE_SETUP_HREF = '/admin/pricing?tab=price-book'

export default function PricebookView({
  rows,
  lists,
  selectedList,
  canAdd,
  canEditPhotos,
  showTaxable,
  failed = false,
}: {
  rows: PricebookRow[]
  lists: Array<{ id: string; label: string }>
  selectedList: string | null
  canAdd: boolean
  canEditPhotos: boolean
  /** Off for a company that charges no sales tax: the screen says nothing about tax. */
  showTaxable: boolean
  failed?: boolean
}) {
  const [q, setQ] = useState('')
  const want = q.trim().toLowerCase()
  const shown = want ? rows.filter((r) => `${r.name} ${r.description ?? ''} ${r.category}`.toLowerCase().includes(want)) : rows
  const groups = new Map<string, PricebookRow[]>()
  for (const r of shown) groups.set(r.category, [...(groups.get(r.category) ?? []), r])
  const cols = showTaxable ? 'sm:grid-cols-[8rem_minmax(0,1fr)_6rem_5rem_11rem_3.5rem_4.5rem]' : 'sm:grid-cols-[8rem_minmax(0,1fr)_6rem_5rem_11rem_3.5rem]'
  // On a phone "+" sits on the title's row.
  const add = canAdd ? (
    <Link href={PRICE_SETUP_HREF} className={buttonVariants({ className: 'min-h-[44px] max-sm:min-w-[44px] max-sm:px-0' })}>
      <span aria-hidden="true" className="text-xl sm:hidden">+</span>
      <span className="max-sm:sr-only">Add item</span>
    </Link>
  ) : null

  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:py-8">
      <PageHeader title="Pricebook" inline primary={rows.length > 0 ? add : null} />

      {/* From 1024px the price list and the search share one row. */}
      <div className="lg:flex lg:items-end lg:gap-3">
      {lists.length > 1 && selectedList ? <PriceListPicker value={selectedList} lists={lists} className="lg:mb-4 lg:w-[280px]" /> : null}
      {!failed && rows.length > 0 ? <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search items" placeholder="Search items" className="mb-4 min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-ink sm:max-w-sm lg:w-80" /> : null}
      </div>

      {failed ? (
        <div role="alert">
          <EmptyState title="Couldn’t load your price book" body="Nothing was changed." action={<a href="/pricebook" className={buttonVariants({ variant: 'secondary' })}>Try again</a>} />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState title="No items on this price list yet." body={canAdd ? 'Items you add show up here and in every quote.' : 'Ask your admin to add items.'} action={canAdd ? <Link href={PRICE_SETUP_HREF} className={buttonVariants({ className: 'min-h-[44px]' })}>Add item</Link> : null} />
      ) : (
        <>
          {groups.size === 0 ? <p className="text-base text-ink">Nothing matches “{q.trim()}”.</p> : null}
          <div className="flex flex-col gap-4">
            {Array.from(groups.entries()).map(([category, items]) => (
              <Card key={category} className="p-3 sm:p-4">
                <h2 className="mb-2 text-lg font-semibold capitalize text-ink">{category}</h2>
                <div className={`hidden gap-3 border-b border-gray-200 pb-2 text-sm font-semibold text-ink sm:grid ${cols}`}>
                  <span>Photo</span><span>Name</span><span>Type</span><span>Unit</span><span className="pr-5 text-right">Unit price</span><span>Labor</span>{showTaxable ? <span>Taxable</span> : null}
                </div>
                <ul className="divide-y divide-gray-200">
                  {items.map((item) => (
                    <li key={item.id} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 text-ink ${cols}`} data-testid="pricebook-row">
                      {/* Phone: the picture alone, left of the name. */}
                      <div>
                        <PricebookItemPhotoCell itemId={item.id} itemName={item.name} initialImageUrl={item.imageUrl} canEdit={canEditPhotos} />
                      </div>
                      <div className="min-w-0 break-words">
                        <p className="text-base font-medium">{item.name}</p>
                        {item.description ? <p className="text-sm">{item.description}</p> : null}
                        <p className="text-sm text-gray-700 sm:hidden"><span className="capitalize">{item.type}</span> · {perUnitPhrase(item.unit)}{item.labor && item.type.toLowerCase() !== 'labor' ? ' · Labor' : ''}{showTaxable && item.taxable ? ' · Taxable' : ''}</p>
                      </div>
                      <span className="hidden text-sm capitalize sm:block">{item.type}</span>
                      <span className="hidden text-sm sm:block">{item.unit === 'percent' ? perUnitPhrase(item.unit) : perUnitLabel(item.unit)}</span>
                      {/* Size options go one per line; on a phone they sit under the name so it keeps its width. */}
                      <span className={`text-base font-semibold tabular-nums sm:pr-5 sm:text-right ${item.price.includes(' · ') ? 'max-sm:col-start-2 max-sm:col-span-2' : 'text-right'}`}>
                        {item.price.split(' · ').map((p) => <span key={p} className="block whitespace-nowrap">{p}</span>)}
                      </span>
                      <span className="hidden text-sm sm:block">{item.labor ? 'Yes' : 'No'}</span>
                      {showTaxable ? <span className="hidden text-sm sm:block">{item.taxable ? 'Yes' : 'No'}</span> : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
