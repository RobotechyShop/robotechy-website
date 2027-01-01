// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NPool } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, nip19, nip59 } from 'nostr-tools';
import { readGiftWrap } from './dmGiftWrap';
import { inboxHistory, type RelayCheckpoints } from './dmInbox';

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

it.each(['outer', 'inner'])(
  'retries an old message after the %s decrypt fails once',
  async (layer) => {
    // A successful sync would put this wrap outside the two-day overlap.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const { user, event: old } = fixture();
    clock.mockRestore();
    const pool = {
      relay: (url: string) => ({
        async *req([{ since }]: [{ since: number }]) {
          if (url !== 'healthy' && since <= old.created_at) yield ['EVENT', 'sub', old];
          yield ['EOSE', 'sub'];
        },
      }),
    } as unknown as NPool;
    const load = (prior: RelayCheckpoints) =>
      inboxHistory(
        pool,
        ['primary', 'mirror', 'healthy'],
        user.pubkey,
        0,
        { batch: 20, total: 100, timeout: 500 },
        () => true,
        vi.fn(),
        prior
      );
    const cipher = user.signer.nip44!;
    const decrypt = cipher.decrypt.bind(cipher);
    const spy = vi.spyOn(cipher, 'decrypt');
    if (layer === 'inner') spy.mockImplementationOnce(decrypt);
    spy.mockRejectedValueOnce(new Error('offline'));
    const prior = { primary: { synced: 1699999000 } };
    const first = await load(prior);
    const failed = await readGiftWrap(first.events[0], user, vi.fn(), first.retry);
    expect(failed.processedMessage.error).toBeTruthy();
    expect(first.complete).toBe(false);
    expect(first.checkpoints.primary).toEqual(prior.primary);
    expect(first.checkpoints.mirror).toBeUndefined();
    expect(first.checkpoints.healthy.synced).toBeGreaterThan(old.created_at);
    const next = await load(first.checkpoints);
    const recovered = await readGiftWrap(next.events[0], user, vi.fn(), next.retry);
    expect(recovered.processedMessage.decryptedContent).toBe('Synthetic message');
    expect(next.complete).toBe(true);
    expect(next.checkpoints.primary.synced).toBeGreaterThan(old.created_at);
  }
);
