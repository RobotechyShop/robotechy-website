import type { NostrEvent } from '@nostrify/nostrify';
import { formatPrice, parseShippingOptionEvent, type ShippingOptionData } from '@/lib/productUtils';
import { shippingCostFor } from '@/lib/shippingSelection';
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

// A quote has no cart or delivery address yet. Display all published methods.
export function postageOptions(events: NostrEvent[]) {
  return events.flatMap((event) => {
    const option = parseShippingOptionEvent(event);
    return option ? [{ ...option, description: event.content.trim() }] : [];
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
