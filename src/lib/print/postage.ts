import type { NostrEvent } from '@nostrify/nostrify';
import { formatPrice, parseShippingOptionEvent, type ShippingOptionData } from '@/lib/productUtils';
import {
  productShippingRefs,
  shippingOptionRef,
  shipsToCountry,
  shippingCostFor,
} from '@/lib/shippingSelection';
import type { estimate } from './estimate';

export interface Postage {
  country: string;
  method?: ShippingOptionData;
}

// A custom print has no listing of its own. Use the base rates referenced
// by on-sale physical products, without their product-specific surcharges.
export function postageOptions(events: NostrEvent[], country: string, listings: NostrEvent[]) {
  if (!country) return [];
  const physicalRefs = new Set(
    listings
      .filter((product) => product.tags.find(([name]) => name === 'type')?.[2] === 'physical')
      .flatMap(productShippingRefs)
      .map(({ ref }) => ref)
  );
  return events.flatMap((event) => {
    const option = parseShippingOptionEvent(event);
    return option && physicalRefs.has(shippingOptionRef(option)) && shipsToCountry(option, country)
      ? [option]
      : [];
  });
}

function postageCost(method: ShippingOptionData) {
  const { amount, currency } = shippingCostFor(method);
  return currency.toUpperCase() === 'BTC'
    ? amount.toFixed(8) + ' BTC'
    : formatPrice(amount, currency);
}

export function postageLabel(method: ShippingOptionData) {
  return method.title + ' · ' + postageCost(method);
}

export function deliveredTotal(quote: ReturnType<typeof estimate>, method: ShippingOptionData) {
  const { amount, currency } = shippingCostFor(method);
  if (!amount) return quote.price;
  if (currency.toUpperCase() === 'GBP')
    return formatPrice((quote.pricePence + Math.round(amount * 100)) / 100, 'GBP');
  // Never silently convert a rate quoted in sats or another currency to pounds.
  return quote.price + ' + ' + postageCost(method);
}
