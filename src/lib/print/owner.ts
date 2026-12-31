import { nip19 } from 'nostr-tools';
import { MERCHANT_PUBKEY } from '@/lib/merchant';

// RobotechyShop handles orders, drafts and quotes. Never fall back to a live
// recipient when a test merchant is missing or an override is malformed.
export function printOwner() {
  const override: string | undefined = import.meta.env.VITE_MERCHANT_NPUB;
  if (override) {
    try {
      const decoded = nip19.decode(override);
      return decoded.type === 'npub' ? decoded.data : '';
    } catch {
      return '';
    }
  }
  return import.meta.env.VITE_TEST_MODE === 'true' ? '' : MERCHANT_PUBKEY;
}

export function shopConversation(account: string | undefined, partner: string | undefined) {
  const owner = printOwner();
  return (
    !!owner &&
    !!account &&
    !!partner &&
    account !== partner &&
    (account === owner || partner === owner)
  );
}
