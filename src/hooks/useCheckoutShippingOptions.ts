import { useMemo } from 'react';
import { useCart } from '@/hooks/useCart';
import { useShopQuery } from '@/hooks/useShopQuery';
import { MERCHANT_PUBKEY } from '@/lib/merchant';
import { PRODUCT_KIND, SHIPPING_OPTION_KIND } from '@/lib/productAdmin';
import { parseProductEvent, type ShippingOptionData } from '@/lib/productUtils';
import { cartShippingOptions, productShippingRefs } from '@/lib/shippingSelection';

export function useCheckoutShippingOptions(enabled = true) {
  const { items } = useCart();
  // Refresh the public catalogue together, without disclosing the customer's
  // cart in relay filters. A saved cart can outlive a listing or its rates.
  const query = useShopQuery({
    enabled: enabled && items.length > 0,
    queryKey: ['shipping-options', 'checkout', MERCHANT_PUBKEY],
    liveOnly: true,
    staleTime: 0,
    filters: [
      { kinds: [PRODUCT_KIND], authors: [MERCHANT_PUBKEY], limit: 100 },
      { kinds: [SHIPPING_OPTION_KIND], authors: [MERCHANT_PUBKEY], limit: 100 },
    ],
    derive: (events) => events.filter((event) => event.pubkey === MERCHANT_PUBKEY),
  });
  const { data, isFetching, isError, refetch } = query;
  const selection = useMemo<{ options: ShippingOptionData[]; error?: string }>(() => {
    const unavailable = {
      options: [],
      error: 'We couldn’t verify all the current listings and postage rates. Please try again.',
    };
    if (isFetching || !items.length) return { options: [] };
    if (isError || !data?.length) return unavailable;
    const products = new Map(
      data
        .filter((e) => e.kind === PRODUCT_KIND)
        .map((event) => [event.tags.find(([key]) => key === 'd')?.[1], event])
    );
    const listings = [];
    for (const { productId, product, quantity } of items) {
      const event = products.get(productId);
      if (!event) return unavailable;
      const current = parseProductEvent(event);
      if (
        !current ||
        (current.visibility && current.visibility !== 'on-sale') ||
        (current.stock !== undefined && current.stock < quantity) ||
        current.price.amount !== product.price.amount ||
        current.price.currency !== product.price.currency ||
        product.event.pubkey !== MERCHANT_PUBKEY
      ) {
        return {
          options: [],
          error:
            'A product in your cart has changed. Remove it and check its current price and availability in the shop.',
        };
      }
      listings.push(event);
    }
    const options = cartShippingOptions(
      listings,
      data.filter((e) => e.kind === SHIPPING_OPTION_KIND)
    );
    // A partial response could hide a cheaper valid option. Do not auto-select
    // the only returned rate when another common method is missing.
    const refs = listings.map((event) => new Set(productShippingRefs(event).map(({ ref }) => ref)));
    const common = [...refs[0]].filter(
      (ref) =>
        ref.startsWith(`${SHIPPING_OPTION_KIND}:${MERCHANT_PUBKEY}:`) &&
        refs.every((set) => set.has(ref))
    );
    if (common.length > options.length) return unavailable;
    return { options };
  }, [data, items, isError, isFetching]);
  return { ...selection, isLoading: isFetching, refetch };
}
