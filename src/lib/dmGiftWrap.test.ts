// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, nip19, nip59 } from 'nostr-tools';
import { readGiftWrap } from './dmGiftWrap';

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  const buyer = generateSecretKey();
  const shop = generateSecretKey();
  const user = { pubkey: getPublicKey(buyer), signer: new NSecSigner(buyer) };
  const sender = getPublicKey(shop);
  vi.stubEnv('VITE_MERCHANT_NPUB', nip19.npubEncode(sender));
  const event = nip59.wrapEvent(
    { kind: 14, tags: [['p', user.pubkey]], content: 'Synthetic message', created_at: 1700000000 },
    shop,
    user.pubkey
  ) as NostrEvent;
  return { user, sender, event };
}

it('keeps project envelopes out of the inbox without prompting a signer', async () => {
  const { user, event } = fixture();
  const decrypt = vi.spyOn(user.signer.nip44!, 'decrypt');
  const result = await readGiftWrap({ ...event, tags: [['k', '30078']] }, user, vi.fn());
  expect(result.processedMessage.ignored).toBe(true);
  expect(decrypt).not.toHaveBeenCalled();
});

it('opens an encrypted message from the shop and identifies its sender', async () => {
  const { user, sender, event } = fixture();
  const result = await readGiftWrap(event, user, vi.fn());
  expect(result.conversationPartner).toBe(sender);
  expect(result.processedMessage.decryptedContent).toBe('Synthetic message');
});

it('stops at the routing envelope when someone other than the shop messages a customer', async () => {
  const { user, event } = fixture();
  vi.stubEnv('VITE_MERCHANT_NPUB', nip19.npubEncode(getPublicKey(generateSecretKey())));
  const decrypt = vi.spyOn(user.signer.nip44!, 'decrypt');
  const result = await readGiftWrap(event, user, vi.fn());
  expect(result.processedMessage.ignored).toBe(true);
  expect(decrypt).toHaveBeenCalledTimes(1);
});

it('does not propagate the signer error text to the error reporter or the inbox', async () => {
  const { user, event } = fixture();
  vi.spyOn(user.signer.nip44!, 'decrypt').mockRejectedValue(new Error('private@example.invalid'));
  const report = vi.fn();
  const result = await readGiftWrap(event, user, report);
  expect(result.processedMessage.error).toBe('Failed to decrypt or parse NIP-17 message');
  expect(report).toHaveBeenCalledWith(new Error('Failed to process NIP-17 gift wrap'));
});
