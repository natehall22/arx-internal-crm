/**
 * The one helper line on the send-a-form screen and the saved-forms dialog. A company with a sale-making flow (the built-in
 * contracts, or online quote approval) sends quotes and contracts from the quote; every other company sends its own
 * agreements from here, so telling it "forms don't create a sale" would contradict how it works.
 */
export function formsHelperLine(hasSaleFlow: boolean): string {
  return hasSaleFlow ? "Quotes and contracts are sent from the quote. Forms don't create a sale." : 'Send forms and your own agreements to sign.'
}
