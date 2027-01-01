import { useMemo } from 'react';
import { useCart } from '@/hooks/useCart';
import { useMerchantShippingOptions } from '@/hooks/useMerchantShippingOptions';
import { cartShippingOptions } from '@/lib/shippingSelection';

export function useCheckoutShippingOptions(enabled = true) {
  const { items } = useCart();
  const { data, isLoading } = useMerchantShippingOptions(enabled);
  const options = useMemo(
    () =>
      cartShippingOptions(
        items.map((item) => item.product.event),
        data ?? []
      ),
    [items, data]
  );
  return { options, isLoading };
}
