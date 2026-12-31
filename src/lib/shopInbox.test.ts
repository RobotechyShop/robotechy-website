// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { inboxHistory, cacheableMessage } from './dmInbox';
import { shopConversation, printOwner } from './print/owner';
import { createOrderTags } from './gammaOrderUtils';
import { orderHistory } from '@/hooks/useOrderHistory';
import { checkImage } from './chatImage';
import { uploadEncrypted, fetchEncrypted } from './encryptedAttachment';
import type { DMContextType } from '@/contexts/DMContext';
const shop = printOwner();
const buyer = 'a'.repeat(64),
  other = 'b'.repeat(64);
function history(complete: boolean) {
  const pool = {
    relay: (url: string) => ({
      async *req() {
        yield ['EVENT', 'sub', { id: url, created_at: 1 }];
        if (!complete && url === 'offline') throw Error('unavailable');
        yield ['EOSE', 'sub'];
      },
    }),
  } as unknown as NPool;
  return inboxHistory(
    pool,
    ['offline', 'online'],
    shop,
    0,
    { batch: 20, total: 100, timeout: 500 },
    () => true,
    () => {}
  );
}
describe('shop-only inbox', () => {
  it('allows only a conversation with the configured shop', () => {
    expect(shopConversation(shop, buyer)).toBe(true);
    expect(shopConversation(buyer, shop)).toBe(true);
    expect(shopConversation(buyer, other)).toBe(false);
    expect(shopConversation(undefined, shop)).toBe(false);
    expect(shopConversation(shop, shop)).toBe(false);
  });
  it('keeps partial history without advancing the sync cursor on a failed relay', async () => {
    expect((await history(false)).complete).toBe(false);
    expect(await history(true)).toMatchObject({
      complete: true,
      events: [{ id: 'offline' }, { id: 'online' }],
    });
  });
  it('combines per-relay pages and ignores superseded sessions', async () => {
    const pool = {
      relay: (url: string) => ({
        async *req([q]: [{ until?: number }]) {
          const times = url === 'busy' ? (q.until ? [3] : [5, 4, 3]) : [2];
          for (const t of times) yield ['EVENT', 'sub', { id: String(t), created_at: t }];
          yield ['EOSE', 'sub'];
        },
      }),
    } as unknown as NPool;
    const load = (active: boolean) =>
      inboxHistory(
        pool,
        ['busy', 'quiet'],
        shop,
        0,
        { batch: 3, total: 20, timeout: 100 },
        () => active,
        () => {}
      );
    expect((await load(true)).events.map((e) => e.id)).toEqual(['5', '4', '3', '2']);
    expect((await load(false)).events).toEqual([]);
  });
  it('keeps the merchant amount even when a later buyer receipt claims a different amount', () => {
    const event = (pubkey: string, kind: number, amount: string) => ({
      kind: 13,
      pubkey,
      decryptedEvent: {
        pubkey,
        kind,
        created_at: kind,
        tags: [
          ['p', pubkey === shop ? buyer : shop],
          ['order', 'id'],
          ['type', '2'],
          ['amount', amount],
        ],
      },
    });
    const invoice = event(shop, 16, '123');
    const receipt = event(buyer, 17, '1');
    for (const messages of [[invoice, receipt], [receipt, invoice], [receipt]]) {
      const threads = new Map([[buyer, { messages }]]) as unknown as DMContextType['messages'];
      expect(orderHistory(threads, shop)[0]).toMatchObject({
        amount: messages.length === 2 ? 123 : undefined,
        label: 'Receipt claimed',
      });
    }
  });
  it('rejects markup disguised as an image, excessive dimensions and invalid media types', () => {
    expect(() =>
      checkImage(
        Uint8Array.from(new TextEncoder().encode('<svg onload="alert(1)"></svg>')).buffer,
        'image/jpeg'
      )
    ).toThrow();
    const data = new ArrayBuffer(24);
    const view = new DataView(data);
    [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 6000, 5000].forEach((n, i) =>
      view.setUint32(i * 4, n)
    );
    expect(() => checkImage(data, 'image/png')).toThrow();
    expect(() => checkImage(data, 'image/svg+xml')).toThrow();
  });
  it('only uploads ciphertext and rejects an altered image key or origin', async () => {
    const data = new Uint8Array(256).fill(63);
    let encrypted = new ArrayBuffer(0);
    const file = await uploadEncrypted(data.buffer, 'image/jpeg', async (f) => {
      encrypted = await f.arrayBuffer();
      const hash = Buffer.from(await crypto.subtle.digest('SHA-256', encrypted)).toString('hex');
      return [['url', 'https://blossom.primal.net/' + hash]];
    });
    expect(encrypted.byteLength).toBe(272);
    const event = file as NostrEvent;
    const fetch = vi.fn(async () => new Response(encrypted));
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(
        fetchEncrypted({ ...event, content: 'https://example.com/file' }, 'image/jpeg', 500)
      ).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
      expect(new Uint8Array(await fetchEncrypted(event, 'image/jpeg', 500))).toEqual(data);
      fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
      await expect(fetchEncrypted(event, 'image/jpeg', 500)).rejects.toThrow('Image unavailable');
      event.tags.find((t) => t[0] === 'decryption-key')![1] = '00'.repeat(32);
      await expect(fetchEncrypted(event, 'image/jpeg', 500)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
it('advances healthy relays separately, resumes capped history and skips cached wraps', async () => {
  const first = await history(false);
  expect(first.checkpoints.online.synced).toBeGreaterThan(0);
  expect(first.checkpoints.offline).toBeUndefined();
  let resumedAt = 0;
  const pool = {
    relay: () => ({
      async *req([q]: [{ until?: number; since: number }]) {
        for (const t of q.until ? [9] : q.since ? [resumedAt] : [10, 9])
          yield ['EVENT', 'sub', { id: String(t), created_at: t }];
        yield ['EOSE', 'sub'];
      },
    }),
  } as unknown as NPool;
  const limits = { batch: 2, total: 2, timeout: 500 };
  const capped = await inboxHistory(
    pool,
    ['busy'],
    shop,
    0,
    limits,
    () => true,
    () => {}
  );
  expect(capped.checkpoints.busy.backfill?.until).toBe(9);
  resumedAt = capped.checkpoints.busy.backfill!.started + 1;
  const resumed = await inboxHistory(
    pool,
    ['busy'],
    shop,
    0,
    limits,
    () => true,
    () => {},
    capped.checkpoints,
    new Set(['9'])
  );
  expect(resumed.events.map((e) => e.created_at)).toEqual([resumedAt]);
  expect(resumed.checkpoints.busy.backfill).toBeUndefined();
  expect(resumed.complete).toBe(true);
});

it('retains id-less historical seals while excluding optimistic placeholders', () => {
  const seal = { kind: 13 };
  expect([seal, { kind: 13, id: 'optimistic-1' }, { kind: 14 }].filter(cacheableMessage)).toEqual([
    seal,
  ]);
});

it('reads older messages past a crowded second without advancing the sync watermark', async () => {
  const cursors: (number | undefined)[] = [];
  const pool = {
    relay: () => ({
      async *req([{ until, since }]: [{ until?: number; since: number }]) {
        if (!since) {
          cursors.push(until);
          const ids = until === 9 ? ['older'] : ['a', 'b'];
          for (const id of ids) yield ['EVENT', 'sub', { id, created_at: id === 'older' ? 9 : 10 }];
        }
        yield ['EOSE', 'sub'];
      },
    }),
  } as unknown as NPool;
  const load = (total: number, previous = {}) =>
    inboxHistory(
      pool,
      ['busy'],
      shop,
      0,
      { batch: 2, total, timeout: 500 },
      () => true,
      () => {},
      previous
    );
  const onePass = await load(10);
  expect(onePass.events.map((e) => e.id)).toEqual(['a', 'b', 'older']);
  expect(onePass.complete).toBe(false);
  expect(onePass.checkpoints.busy).toEqual({ synced: 0 });
  expect(cursors).toEqual([undefined, 10, 9]);
  const capped = await load(4);
  expect(capped.checkpoints.busy.backfill?.until).toBe(9);
  const resumed = await load(4, capped.checkpoints);
  expect(resumed.events.map((e) => e.id)).toEqual(['older']);
  expect(resumed.complete).toBe(false);
  expect(resumed.checkpoints.busy).toEqual({ synced: 0 });
});

it('shows signed-in orders with or without a backup email, omitting a blank email tag', () => {
  for (const email of ['   ', ' buyer@example.org ']) {
    const tags = createOrderTags(
      'order-1',
      [],
      {
        name: '',
        email,
        address: '',
        city: '',
        state: '',
        postalCode: '',
        country: 'GB',
        shippingZone: 'uk',
      },
      shop,
      123
    );
    expect(tags.filter(([key]) => key === 'email')).toEqual(
      email.trim() ? [['email', email.trim()]] : []
    );
    const message = {
      kind: 13,
      pubkey: buyer,
      decryptedEvent: { kind: 16, pubkey: buyer, created_at: 10, tags },
    };
    const threads = new Map([
      [buyer, { messages: [message] }],
    ]) as unknown as DMContextType['messages'];
    expect(orderHistory(threads, shop)).toMatchObject([
      { id: 'order-1', buyer, label: 'Order placed' },
    ]);
  }
});
