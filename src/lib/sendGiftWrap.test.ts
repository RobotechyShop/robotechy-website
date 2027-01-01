// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NPool } from '@nostrify/nostrify';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip59,
  verifyEvent,
} from 'nostr-tools';
import { sendGiftWrap } from './sendGiftWrap';

function fixture() {
  const buyer = generateSecretKey();
  const shop = generateSecretKey();
  const signer = new NSecSigner(buyer);
  const recipient = getPublicKey(shop);
  const rumor = {
    kind: 16,
    pubkey: getPublicKey(buyer),
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['p', recipient],
      ['order', 'synthetic'],
    ],
    content: 'Synthetic order',
  };
  const list = (key: Uint8Array, relay: string) =>
    finalizeEvent(
      {
        kind: 10050,
        created_at: rumor.created_at,
        tags: [['relay', relay]],
        content: '',
      },
      key
    );
  const query = vi.fn(async () => [
    list(shop, 'wss://shop.invalid'),
    list(buyer, 'wss://buyer.invalid'),
  ]);
  const event = vi.fn(async (_wrap: NostrEvent, _opts: { relays: string[] }) => {});
  const warn = vi.fn();
  const send = () =>
    sendGiftWrap({ query, event } as unknown as NPool, signer, recipient, rumor, warn);
  return { buyer, shop, recipient, rumor, event, warn, send, signer };
}

it('waits for recipient acknowledgement then sends independently signed wraps of one rumor', async () => {
  const { buyer, shop, recipient, rumor, event, warn, send } = fixture();
  let ack!: () => void;
  event.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        ack = resolve;
      })
  );
  const pending = send();
  await vi.waitFor(() => expect(event).toHaveBeenCalledTimes(1));
  const [delivery, destination] = event.mock.calls[0];
  expect(destination.relays).toEqual(['wss://shop.invalid']);
  expect(delivery.tags).toEqual([['p', recipient]]);
  ack();
  expect(await pending).toBe(delivery);
  expect(event).toHaveBeenCalledTimes(2);
  const [copy, source] = event.mock.calls[1];
  expect(source.relays).toEqual(['wss://buyer.invalid']);
  expect(copy.tags).toEqual([['p', rumor.pubkey]]);
  expect(copy.pubkey).not.toBe(delivery.pubkey);
  for (const wrap of [delivery, copy])
    expect(verifyEvent(JSON.parse(JSON.stringify(wrap)))).toBe(true);
  // unwrapEvent also rejects a missing or invalid seal signature.
  const opened = nip59.unwrapEvent(delivery, shop);
  expect(opened).toEqual({ ...rumor, id: getEventHash(rumor) });
  expect(nip59.unwrapEvent(copy, buyer)).toEqual(opened);
  expect(warn).not.toHaveBeenCalled();
});

it('rejects a recipient relay failure without publishing the sender copy', async () => {
  const { event, warn, send } = fixture();
  event.mockRejectedValueOnce(new Error('recipient unavailable'));
  await expect(send()).rejects.toThrow('recipient unavailable');
  expect(event).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

it.each(['relay', 'signer'])(
  'warns without failing delivery if the sender %s rejects the copy',
  async (failure) => {
    const { event, warn, send, signer } = fixture();
    if (failure === 'relay')
      event.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    else {
      const sign = signer.signEvent.bind(signer);
      vi.spyOn(signer, 'signEvent')
        .mockImplementationOnce(sign)
        .mockRejectedValueOnce(new Error('declined'));
    }
    const delivered = await send();
    expect(delivered).toBe(event.mock.calls[0][0]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Message sent, but your copy could not be saved' })
    );
  }
);
