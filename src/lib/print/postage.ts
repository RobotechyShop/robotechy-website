import type { NostrEvent } from '@nostrify/nostrify';
import { formatPrice, parseShippingOptionEvent, type ShippingOptionData } from '@/lib/productUtils';
import { filterShippingOptions, shippingCostFor } from '@/lib/shippingSelection';
import type { estimate } from './estimate';

export interface Postage {
  country: string;
  method?: ShippingOptionData;
}

export function postageOptions(events: NostrEvent[], country: string) {
  if (!country) return [];
  const options = events.flatMap((event) => {
    const price = event.tags.find(([name]) => name === 'price');
    // Missing prices in older listings must not imply free delivery.
    if (
      !price?.[2]?.trim() ||
      !/^\d+(\.\d+)?$/.test(price[1]) ||
      !Number.isFinite(Number(price[1]))
    )
      return [];
    const option = parseShippingOptionEvent(event);
    return option ? [option] : [];
  });
  return filterShippingOptions(options, country);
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
