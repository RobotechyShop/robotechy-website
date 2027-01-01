import type { NostrEvent } from '@nostrify/nostrify';
import {
  formatPrice,
  parseProductEvent,
  parseShippingOptionEvent,
  type ShippingOptionData,
} from '@/lib/productUtils';
import { PRODUCT_KIND, SHIPPING_OPTION_KIND } from '@/lib/productAdmin';
import { shippingCostFor, shippingOptionRef } from '@/lib/shippingSelection';
import { decodeMerchantPubkey, MERCHANT_PUBKEY, PRODUCTION_MERCHANT_NPUB } from '@/lib/merchant';
import type { estimate } from './estimate';

// Test releases may preview the public shop's rates without changing where
// requests are sent or whose products, orders and owner tools are accessible.
export function printPostageAuthor() {
  return import.meta.env.VITE_TEST_MODE === 'true' &&
    import.meta.env.VITE_PREVIEW_SHOP_POSTAGE === 'true'
    ? decodeMerchantPubkey(PRODUCTION_MERCHANT_NPUB)
    : MERCHANT_PUBKEY;
}

export interface Postage {
  method?: ShippingOptionData;
}

// The shop also publishes online delivery as a standard service. Use the
// methods assigned to its physical products, regardless of name or price.
export function postageOptions(events: NostrEvent[], author: string) {
  const physicalRefs = new Set<string>();
  for (const event of events) {
    if (event.kind !== PRODUCT_KIND || event.pubkey !== author) continue;
    const listing = parseProductEvent(event);
    if (listing?.type?.format !== 'physical') continue;
    if (listing.visibility && listing.visibility !== 'on-sale') continue;
    for (const ref of listing.shippingOptions) physicalRefs.add(ref);
  }
  return events
    .flatMap((event) => {
      if (event.kind !== SHIPPING_OPTION_KIND || event.pubkey !== author) return [];
      const option = parseShippingOptionEvent(event);
      return option && physicalRefs.has(shippingOptionRef(option))
        ? [{ ...option, description: event.content.trim() }]
        : [];
    })
    .sort((a, b) => a.title.localeCompare(b.title));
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
