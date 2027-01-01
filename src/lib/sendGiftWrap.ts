import type { NostrEvent, NostrSigner, NPool } from '@nostrify/nostrify';
import { getEventHash, nip59 } from 'nostr-tools';
import { inboxRelays } from './dmInbox';
import { SHOP_QUERY_TIMEOUT_MS, SHOP_RELAYS } from './shopRelays';

export async function sendGiftWrap(
  nostr: NPool,
  signer: NostrSigner,
  recipient: string,
  rumor: Omit<NostrEvent, 'id' | 'sig'>,
  warn: (message: { title: string; description: string }) => void
) {
  const cipher = signer.nip44;
  if (!cipher) throw new Error('NIP-44 encryption not available');
  const message = JSON.stringify({ ...rumor, id: getEventHash(rumor) });
  const lists = await nostr.query([{ kinds: [10050], authors: [recipient, rumor.pubkey] }], {
    relays: [...SHOP_RELAYS],
    signal: AbortSignal.timeout(SHOP_QUERY_TIMEOUT_MS),
  });
  const publish = async (to: string) => {
    const seal = await signer.signEvent({
      kind: 13,
      created_at: rumor.created_at - Math.floor(Math.random() * 172800),
      tags: [],
      content: await cipher.encrypt(to, message),
    });
    const wrap = nip59.createWrap(seal, to);
    await nostr.event(wrap, {
      relays: inboxRelays(lists, to),
      signal: AbortSignal.timeout(15000),
    });
    return wrap;
  };

  // Only a recipient relay ACK counts. A failure creating or publishing the
  // second copy must never turn an acknowledged send into a failed send.
  const recipientWrap = await publish(recipient);
  try {
    await publish(rumor.pubkey);
  } catch {
    warn({
      title: 'Message sent, but your copy could not be saved',
      description: 'It may disappear from your history after you reload. Avoid sending it twice.',
    });
  }
  return recipientWrap;
}
