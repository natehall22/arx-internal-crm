'use client'

import AddressAutocomplete from '@/components/AddressAutocomplete'
import { useState, useTransition, useEffect } from 'react'

interface ProjectAddressEditProps {
  currentAddress: string | null
  updateAddressAction: (formData: FormData) => Promise<void>
}

export default function ProjectAddressEdit({
  currentAddress,
  updateAddressAction,
}: ProjectAddressEditProps) {
  const [value, setValue] = useState(currentAddress ?? '')
  const [isPending, startTransition] = useTransition()
  const [showSuccess, setShowSuccess] = useState(false)

  useEffect(() => {
    setValue(currentAddress ?? '')
  }, [currentAddress])

  return (
    <div className="relative mt-1">
      <p className="text-xs text-gray-700 mb-2">
        Job site address on this project. It may have been copied from the proposal when the project was
        created — it does not auto-update when you link a customer.
      </p>
      <form
        className="flex flex-col sm:flex-row sm:items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const fd = new FormData(e.currentTarget)
          startTransition(() => {
            void (async () => {
              await updateAddressAction(fd)
              setShowSuccess(true)
              setTimeout(() => setShowSuccess(false), 3000)
            })()
          })
        }}
      >
        <AddressAutocomplete
          mode="full"
          name="address"
          autoComplete="street-address"
          value={value}
          onChange={setValue}
          disabled={isPending}
          containerClassName="min-w-0 flex-1"
          className="w-full min-w-0 rounded-md border border-gray-300 px-3 py-2 text-base"
          placeholder="Street, city, state, ZIP"
        />
        <button
          type="submit"
          disabled={isPending || !value.trim()}
          className="shrink-0 text-sm max-sm:min-h-tap bg-brand-700 text-white px-3 py-2 rounded-md hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed"
        >
          {isPending ? 'Saving…' : 'Save'}
        </button>
      </form>
      {showSuccess && (
        <div className="absolute top-full left-0 mt-2 px-3 py-2 bg-green-100 text-green-800 text-xs rounded-md shadow-sm border border-green-200 z-10">
          Address updated
        </div>
      )}
    </div>
  )
}
