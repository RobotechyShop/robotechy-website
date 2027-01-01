import { useShopQuery } from '@/hooks/useShopQuery';
import { PRODUCT_KIND, SHIPPING_OPTION_KIND } from '@/lib/productAdmin';
import { postageOptions, printPostageAuthor } from '@/lib/print/postage';

export function usePrintPostage() {
  const author = printPostageAuthor();
  return useShopQuery({
    queryKey: ['shipping-options', 'custom-prints', author],
    deletionAuthor: author,
    filters: [
      { kinds: [PRODUCT_KIND], authors: [author], limit: 100 },
      { kinds: [SHIPPING_OPTION_KIND], authors: [author], limit: 100 },
    ],
    derive: (events) => postageOptions(events, author),
  });
}
