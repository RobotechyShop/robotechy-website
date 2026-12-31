import type { NostrEvent } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';
import { SHOP_RELAYS } from './shopRelays';

export function inboxRelays(events: NostrEvent[], pubkey: string) {
  const list = events.find(
    (event) => event.kind === 10050 && event.pubkey === pubkey && verifyEvent(event)
  );
  // The shop owner currently has no dedicated inbox list. Use the same
  // relays the storefront listens on until he publishes one.
  if (!list) return [...SHOP_RELAYS];
  const relays = list.tags
    .filter(
      ([name, url]) => name === 'relay' && URL.canParse(url) && new URL(url).protocol === 'wss:'
    )
    .map(([, url]) => url)
    .slice(0, 10);
  return relays.length ? relays : [...SHOP_RELAYS];
}
