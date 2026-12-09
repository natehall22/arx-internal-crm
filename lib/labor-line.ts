/**
 * A sold line whose price book item is flagged "Labor" (`pricebook_items.is_labor`): a pricing or labor charge, not something the
 * crew installs or loads. ONE rule for every crew-facing list (run sheet add-ons, truck load list). Only an explicit true counts, so
 * a line with no price book link, or a flag that could not be read, still shows.
 */
export function isLaborLine(line: { is_labor?: unknown }): boolean {
  return line.is_labor === true
}
