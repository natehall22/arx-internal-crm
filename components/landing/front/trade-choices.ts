/** The "What do you do?" choices: the walkthrough form offers them and the request email accepts nothing else. */
import { TRADES } from './copy'

export const OTHER_TRADE = 'Something else'
export const TRADE_CHOICES: readonly string[] = [...TRADES.map((t) => t.label), OTHER_TRADE]
