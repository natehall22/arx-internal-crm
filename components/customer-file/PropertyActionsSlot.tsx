import { PROPERTY_ACTIONS_SLOT_ID } from '@/lib/properties'

/**
 * An empty spot beside the customer's address. PropertiesCard fills it with "+ Add property" (and "N properties") once the
 * page loads, so the one add flow stays in the card. Render at most ONE per page. The spot keeps one button's height so the page does not jump when the button arrives. Only rendered for companies that use the header button (not roofing).
 */
export default function PropertyActionsSlot() {
  return <div id={PROPERTY_ACTIONS_SLOT_ID} className="mt-1 flex min-h-tap flex-wrap items-center gap-x-4 gap-y-1" />
}
