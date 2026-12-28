/// <reference types="next/image-types/global" />
/**
 * The page's own pictures, imported so each new one gets a new address (nobody keeps seeing an old one).
 * Heroes: the cleaning, service and roofing pictures, regraded from public/brand/hero (same frame, same gold line).
 * Screens: photographs of the real Today, Schedule, My day and customer quote screens with the sample data in copy.ts.
 */
import type { StaticImageData } from 'next/image'
import type { TradeId } from './copy'
import cleaningFull from './pictures/cleaning-full-1920x1500.webp'
import cleaningFullPhone from './pictures/cleaning-full-900x700.webp'
import cleaningBase from './pictures/cleaning-no-ribbon-1920x1500.webp'
import cleaningBasePhone from './pictures/cleaning-no-ribbon-900x700.webp'
import roofingFull from './pictures/roofing-full-1920x1500.webp'
import roofingFullPhone from './pictures/roofing-full-900x700.webp'
import roofingBase from './pictures/roofing-no-ribbon-1920x1500.webp'
import roofingBasePhone from './pictures/roofing-no-ribbon-900x700.webp'
import serviceFull from './pictures/service-full-1920x1500.webp'
import serviceFullPhone from './pictures/service-full-900x700.webp'
import serviceBase from './pictures/service-no-ribbon-1920x1500.webp'
import serviceBasePhone from './pictures/service-no-ribbon-900x700.webp'
import officeLawn from './pictures/office-lawn.webp'
import officeCleaning from './pictures/office-cleaning.webp'
import officeService from './pictures/office-service.webp'
import officeBuilder from './pictures/office-builder.webp'
import officeRoofing from './pictures/office-roofing.webp'
import officePhoneLawn from './pictures/office-phone-lawn.webp'
import officePhoneCleaning from './pictures/office-phone-cleaning.webp'
import officePhoneService from './pictures/office-phone-service.webp'
import officePhoneBuilder from './pictures/office-phone-builder.webp'
import officePhoneRoofing from './pictures/office-phone-roofing.webp'
import scheduleLawn from './pictures/schedule-lawn.webp'
import scheduleCleaning from './pictures/schedule-cleaning.webp'
import scheduleService from './pictures/schedule-service.webp'
import scheduleBuilder from './pictures/schedule-builder.webp'
import scheduleRoofing from './pictures/schedule-roofing.webp'
import schedulePhoneLawn from './pictures/schedule-phone-lawn.webp'
import schedulePhoneCleaning from './pictures/schedule-phone-cleaning.webp'
import schedulePhoneService from './pictures/schedule-phone-service.webp'
import schedulePhoneBuilder from './pictures/schedule-phone-builder.webp'
import schedulePhoneRoofing from './pictures/schedule-phone-roofing.webp'
import crewLawn from './pictures/crew-lawn.webp'
import crewCleaning from './pictures/crew-cleaning.webp'
import crewService from './pictures/crew-service.webp'
import crewBuilder from './pictures/crew-builder.webp'
import crewRoofing from './pictures/crew-roofing.webp'
import quoteLawn from './pictures/quote-lawn.webp'
import quoteCleaning from './pictures/quote-cleaning.webp'
import quoteService from './pictures/quote-service.webp'
import quoteBuilder from './pictures/quote-builder.webp'
import quoteRoofing from './pictures/quote-roofing.webp'

type Layer = 'full' | 'no-ribbon'
type Size = '1920x1500' | '900x700'
const HERO: Partial<Record<TradeId, Record<Layer, Record<Size, StaticImageData>>>> = {
  cleaning: { full: { '1920x1500': cleaningFull, '900x700': cleaningFullPhone }, 'no-ribbon': { '1920x1500': cleaningBase, '900x700': cleaningBasePhone } },
  roofing: { full: { '1920x1500': roofingFull, '900x700': roofingFullPhone }, 'no-ribbon': { '1920x1500': roofingBase, '900x700': roofingBasePhone } },
  service: { full: { '1920x1500': serviceFull, '900x700': serviceFullPhone }, 'no-ribbon': { '1920x1500': serviceBase, '900x700': serviceBasePhone } },
}

export const hero = (id: TradeId, layer: Layer | 'ribbon', size: Size): string => (layer === 'ribbon' ? undefined : HERO[id]?.[layer][size].src) ?? `/brand/hero/${id}-${layer}-${size}.webp`

export type Shot = 'office' | 'officePhone' | 'schedule' | 'schedulePhone' | 'crew' | 'quote'
export const SCREENS: Record<Shot, Record<TradeId, StaticImageData>> = {
  office: { lawn: officeLawn, cleaning: officeCleaning, service: officeService, builder: officeBuilder, roofing: officeRoofing },
  officePhone: { lawn: officePhoneLawn, cleaning: officePhoneCleaning, service: officePhoneService, builder: officePhoneBuilder, roofing: officePhoneRoofing },
  schedule: { lawn: scheduleLawn, cleaning: scheduleCleaning, service: scheduleService, builder: scheduleBuilder, roofing: scheduleRoofing },
  schedulePhone: { lawn: schedulePhoneLawn, cleaning: schedulePhoneCleaning, service: schedulePhoneService, builder: schedulePhoneBuilder, roofing: schedulePhoneRoofing },
  crew: { lawn: crewLawn, cleaning: crewCleaning, service: crewService, builder: crewBuilder, roofing: crewRoofing },
  quote: { lawn: quoteLawn, cleaning: quoteCleaning, service: quoteService, builder: quoteBuilder, roofing: quoteRoofing },
}
