import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateSecretKey, nip59, nip44, finalizeEvent } from 'nostr-tools';
import { InboxBatch, NostrClient } from '../lib/nostr.js';
import { SignerTimeout } from '../lib/shopSigner.js';
import { ProcessedStore } from '../lib/processedStore.js';
import {
  handleOrder,
  handlePaymentReceipt,
  retryDeliveries,
  recheckSettlements,
} from '../index.js';
import { orderRumor, shopCatalog, RATES, merchantPk, merchantSk } from './helpers/shop.js';
const buyer = 'b'.repeat(64);
const proof = '3a'.repeat(32);
const invoice = {
  buyerPubkey: buyer,
  invoice: 'lnbc1fixture',
  amountSats: 81250,
  paymentHash: createHash('sha256').update(Buffer.from(proof, 'hex')).digest('hex'),
  verifyUrl: 'https://example.invalid/verify',
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'store.json');
  const restore = () => new ProcessedStore(file);
  const calls = [];
  const client = {
    pubkey: merchantPk,
    async sendGiftWrap(to, event) {
      calls.push({
        to,
        kind: event.kind,
        status: event.tags.find(([tag]) => tag === 'status')?.[1],
      });
    },
  };
  const offline = {
    ...client,
    async sendGiftWrap() {
      throw new Error('offline');
    },
  };
  return { client, offline, calls, restore, store: restore(), file };
}
const response = (data) => ({
  fetch: async () => ({ ok: true, json: async () => data }),
  attempts: 1,
});
test('disjoint envelopes progress despite a timeout, quarantine expires and completed IDs survive restart', async (t) => {
  const { store, restore } = fixture(t);
  const batch = new InboxBatch(store);
  const items = ['bad', 'first', 'second'].map((id) => ({ id }));
  const attempts = [];
  const open = async ({ id }) => {
    attempts.push(id);
    if (id === 'bad') throw new SignerTimeout();
  };
  for (let i = 0; i < 5; i++) await batch.run(items, open, undefined, 100 + i);
  assert.deepEqual(attempts, ['bad', 'first', 'second', 'bad', 'bad']);
  await batch.run(items, open, undefined, 301000);
  assert.equal(attempts.length, 6);
  const restored = new InboxBatch(restore());
  await restored.run(items, async ({ id }) => {
    attempts.push(id);
  });
  assert.equal(attempts.at(-1), 'bad');
  assert.equal(attempts.length, 7);
  let max = 0,
    busy = 0,
    count = 0;
  await restored.run(
    Array.from({ length: 70 }, (_, i) => ({ id: String(i) })),
    async () => {
      count++;
      max = Math.max(max, ++busy);
      await Promise.resolve();
      busy--;
    }
  );
  assert.equal(count, 32);
  assert.equal(max, 3);
});
test('interruption during provider creation leaves a recoverable cancellation with no contact details', async (t) => {
  const { store, client, offline, calls, restore, file } = fixture(t);
  const order = orderRumor({
    buyerPubkey: buyer,
    orderId: 'id',
    amount: 81250,
    address: 'PRIVATE',
  });
  let started;
  const barrier = new Promise((resolve) => {
    started = resolve;
  });
  // Model process death by never resolving the interrupted provider call.
  void handleOrder(order, client, {
    store,
    loadCatalog: async () => shopCatalog(),
    getRates: async () => RATES,
    generateInvoice: async () => {
      started();
      return new Promise(() => {});
    },
  });
  await barrier;
  assert.equal(readFileSync(file, 'utf8').includes('PRIVATE'), false);
  await retryDeliveries(offline, restore());
  const recovered = restore();
  await retryDeliveries(client, recovered);
  await handleOrder(order, client, { store: recovered });
  await retryDeliveries(client, restore());
  assert.deepEqual(
    calls.map((call) => call.status),
    ['cancelled', undefined]
  );
  assert.equal(restore().actions.size, 0);
});
test('expired delivery retries cancellation across restarts and never sends an old invoice', async (t) => {
  const { store, calls, restore, offline, client } = fixture(t);
  store.addInvoice('id', { ...invoice, deliveryPending: true });
  store.getInvoice('id').createdAt -= 1000;
  await retryDeliveries(offline, store);
  assert.equal(restore().getInvoice('id').deliveryExpired, true);
  await retryDeliveries(
    {
      ...client,
      sendGiftWrap: async (to, event) => {
        if (event.kind === 14) throw Error();
        await client.sendGiftWrap(to, event);
      },
    },
    restore()
  );
  await retryDeliveries(client, restore());
  await retryDeliveries(client, restore());
  assert.deepEqual(calls, [
    { to: buyer, kind: 16, status: 'cancelled' },
    { to: buyer, kind: 14, status: undefined },
  ]);
});
test('a generic client payment needs provider proof for this invoice, confirmation survives signer outage', async (t) => {
  const { store, restore, calls, offline, client } = fixture(t);
  store.addInvoice('id', invoice);
  for (const value of [
    { settled: true },
    { settled: true, preimage: '00'.repeat(32) },
    { settled: true, pr: 'other', preimage: proof },
  ]) {
    await recheckSettlements(client, store, response(value));
    assert.equal(store.getInvoice('id').paidAt, undefined);
  }
  await recheckSettlements(offline, store, response({ settled: true, preimage: proof }));
  assert.ok(restore().getInvoice('id').paidAt);
  await retryDeliveries(client, restore());
  await retryDeliveries(client, restore());
  assert.deepEqual(
    calls.map((call) => call.status),
    ['confirmed', undefined]
  );
});
test('a verified but initially unsettled receipt is confirmed by a later provider check without storing the proof', async (t) => {
  const { store, restore, calls, file, client } = fixture(t);
  store.addInvoice('id', invoice);
  await handlePaymentReceipt(
    {
      kind: 17,
      pubkey: buyer,
      tags: [
        ['order', 'id'],
        ['payment', 'lightning', invoice.invoice, proof],
      ],
    },
    client,
    { store, verify: response({ settled: false }) }
  );
  assert.equal(store.getInvoice('id').paidAt, undefined);
  assert.equal(readFileSync(file, 'utf8').includes(proof), false);
  await recheckSettlements(client, restore(), response({ settled: true }));
  assert.ok(restore().getInvoice('id').paidAt);
  assert.deepEqual(
    calls.map((call) => call.status),
    [undefined, 'confirmed', undefined]
  );
});

test('a delivered card with a missing chat copy stays payable, and legacy expired records notify once', async (t) => {
  const { store, restore, client, calls } = fixture(t);
  store.addInvoice('card', { ...invoice, deliveryPending: true });
  store.markCardDelivered('card');
  store.getInvoice('card').createdAt -= 1000;
  store.addInvoice('old', invoice);
  store.getInvoice('old').deliveryExpired = true;
  store.save();
  await retryDeliveries(client, restore());
  await retryDeliveries(client, restore());
  assert.equal(restore().getInvoice('card').deliveryExpired, undefined);
  assert.equal(restore().getInvoice('card').deliveryPending, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].status, 'cancelled');
});

test('startup fails closed with a stage and allowlisted code, without file contents or private paths', (t) => {
  const { file } = fixture(t);
  const run = () =>
    spawnSync(process.execPath, [fileURLToPath(new URL('../index.js', import.meta.url))], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PROCESSED_STORE_PATH: file,
        PAYMENTS_STATUS_PATH: file + '.status',
        NOSTR_CLIENT_KEY_FILE: file + '.private-path',
        NOSTR_BUNKER_FILE: file + '.unavailable',
      },
    });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /shop signer Error ENOENT/);
  assert.ok(!missing.stderr.includes(file));
  writeFileSync(file, 'private-broken-file');
  const corrupt = run();
  assert.equal(corrupt.status, 1);
  assert.match(corrupt.stderr, /order store Error STORE_INVALID/);
  assert.ok(!corrupt.stderr.includes('private-broken-file'));
  assert.equal(readFileSync(file, 'utf8'), 'private-broken-file');
});

test('held orders recover as one cancellation without storing pricing or delivery fields', async (t) => {
  const { store, client, calls, restore, file } = fixture(t);
  const pending = new Map();
  const order = orderRumor({
    buyerPubkey: buyer,
    orderId: 'held',
    amount: 81250,
    address: 'SECRET-ADDRESS',
  });
  const deps = { store, pending, isLightningHealthy: () => false };
  // Once reserved on disk, the poller can safely acknowledge this wrap. The
  // journal handles recovery even if the relay forgets it before restart.
  const batch = new InboxBatch(store);
  await batch.run([{ id: 'outage-wrap' }], () => handleOrder(order, client, deps));
  assert.ok(store.wraps.has('outage-wrap'));
  const held = pending.get('held');
  await handleOrder(order, client, deps);
  assert.equal(pending.get('held'), held);
  assert.equal(pending.size, 1);
  await retryDeliveries(client, store);
  assert.equal(calls.length, 0);
  const persisted = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(persisted.actions.held, { state: 'received', buyerPubkey: buyer });
  assert.doesNotMatch(JSON.stringify(persisted), /SECRET-ADDRESS|countryCode|shippingRef|items/);
  const after = restore();
  await new InboxBatch(after).run([{ id: 'outage-wrap' }], () => assert.fail('replayed wrap'));
  await retryDeliveries(client, after);
  await handleOrder(order, client, { store: after });
  await retryDeliveries(client, restore());
  assert.deepEqual(
    calls.map((c) => c.status),
    ['cancelled', undefined]
  );
});

test('import keeps dedup and retry state, strips unrelated fields and replaces stale temporary files', (t) => {
  const { file, restore } = fixture(t);
  const now = Math.floor(Date.now() / 1000);
  const marker = 'synthetic-buyer@example.invalid';
  const legacy = {
    orders: { id: now },
    receipts: { previous: now },
    invoices: { id: { ...invoice, createdAt: now, email: marker } },
    actions: { other: { buyerPubkey: buyer, state: 'received', notes: marker } },
  };
  writeFileSync(file, JSON.stringify(legacy));
  writeFileSync(file + '.tmp', 'partial write');
  chmodSync(file + '.tmp', 0o644);
  const imported = restore();
  assert.equal(imported.getInvoice('id').email, undefined);
  assert.equal(imported.actions.get('other').notes, undefined);
  imported.save();
  assert.ok(!readFileSync(file, 'utf8').includes(marker));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  const restarted = restore();
  assert.ok(restarted.hasOrder('id'));
  assert.ok(restarted.hasReceipt('previous'));
  assert.equal(restarted.actions.get('other').state, 'interrupted');
  assert.throws(() => restarted.addInvoice('id', invoice));
});

test('a late provider settlement replaces an undelivered cancellation across restarts', async (t) => {
  const { store, restore, offline, client, calls } = fixture(t);
  store.addInvoice('id', { ...invoice, deliveryPending: true });
  store.markDeliveryExpired('id');
  await retryDeliveries(offline, restore());
  assert.equal(restore().actions.get('id').state, 'expired');
  await recheckSettlements(offline, restore(), response({ settled: true, preimage: proof }));
  assert.equal(restore().actions.get('id').state, 'confirmed');
  await retryDeliveries(client, restore());
  await retryDeliveries(client, restore());
  assert.deepEqual(
    calls.map((call) => call.status),
    ['confirmed', undefined]
  );
  assert.ok(restore().getInvoice('id').paidAt);
  assert.equal(restore().actions.size, 0);
});

test('quiet inbox cannot replay a cancellation after the dedup window', async (t) => {
  const { file } = fixture(t);
  const day = 86400;
  const start = 1800000000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start * 1000 });
  const store = new ProcessedStore(file, 2 * day);
  const client = new NostrClient({}, []);
  const old = { id: 'old-wrap', created_at: start - day / 5 };
  const recent = { id: 'new-wrap', created_at: start + 1.5 * day };
  const cursors = [];
  const processed = [];
  client.pool.querySync = async (_, filter) => {
    cursors.push(filter.since);
    // Include a stale wrap even if the relay ignores the query floor.
    return cursors.length === 1
      ? [old]
      : [old, recent, { id: 'future', created_at: start + 3 * day }];
  };
  const stop = client.subscribe(
    { since: start - 2 * day },
    async (event) => {
      processed.push(event.id);
      if (event.id === old.id) {
        store.addOrder('cancelled', buyer);
        store.markCancelled('cancelled', buyer);
        store.finishStatus('cancelled', 'cancelled');
      }
    },
    5000,
    2 * day,
    store
  );
  await new Promise(setImmediate);
  t.mock.timers.setTime((start + 2.5 * day) * 1000);
  store.prune();
  assert.equal(store.hasOrder('cancelled'), false);
  assert.equal(store.wraps.has(old.id), false);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  await stop();
  assert.equal(cursors[1], start + day / 2);
  assert.deepEqual(processed, [old.id, recent.id]);
});

test('invalid buyer keys cannot reserve orders or poison a restart', async (t) => {
  const { client, store, restore, calls } = fixture(t);
  store.addOrder('good', buyer);
  const invalid = 'A'.repeat(64);
  let priced = false;
  await handleOrder(orderRumor({ buyerPubkey: invalid, orderId: 'bad', amount: 81250 }), client, {
    store,
    loadCatalog: async () => {
      priced = true;
      return shopCatalog();
    },
  });
  assert.equal(priced, false);
  assert.deepEqual(calls, []);
  for (const key of [invalid, '', null, [buyer]]) {
    assert.throws(() => store.addOrder('bad', key), /Invalid buyer/);
    assert.throws(() => store.markCancelled('bad', key), /Invalid buyer/);
  }
  assert.equal(store.hasOrder('bad'), false);
  const restarted = restore();
  assert.equal(restarted.hasOrder('good'), true);
  assert.equal(restarted.hasOrder('bad'), false);
});

test('invoice retries reuse the original message timestamps across restarts', async (t) => {
  const { store, restore } = fixture(t);
  const start = 1800000000;
  let now = start;
  t.mock.method(Date, 'now', () => now * 1000);
  store.addInvoice('id', { ...invoice, deliveryPending: true });
  const messages = [];
  const client = {
    async sendGiftWrap(_, message) {
      messages.push(message);
      if (messages.length === 1) throw Error('missing ACK');
    },
  };
  await retryDeliveries(client, restore());
  now += 100;
  await retryDeliveries(client, restore());
  assert.deepEqual(
    messages.map((m) => m.kind),
    [16, 14, 16]
  );
  assert.deepEqual(messages[0], messages[2]);
  assert.ok(messages.every((m) => m.created_at === start));
});

test('a responsive signer without decrypt permission cannot acknowledge an order or pass readiness', async (t) => {
  const { store, restore } = fixture(t);
  let denied = 'decrypt';
  const signer = {
    ping: async () => 'pong',
    nip44Encrypt: async (pk, text) => nip44.encrypt(text, nip44.getConversationKey(merchantSk, pk)),
    nip44Decrypt: async (pk, data) => {
      if (denied === 'decrypt') throw Error('unauthorized');
      return nip44.decrypt(data, nip44.getConversationKey(merchantSk, pk));
    },
    signEvent: async (template) => {
      if (denied === 'sign') throw Error('unauthorized');
      return finalizeEvent(template, merchantSk);
    },
  };
  const client = new NostrClient(signer, []);
  client.pubkey = merchantPk;
  const wrap = nip59.wrapEvent(
    { kind: 16, tags: [['p', merchantPk]], content: 'order' },
    generateSecretKey(),
    merchantPk
  );
  const handled = [];
  const receive = async (event) => {
    const rumor = await client.unwrapGiftWrap(event);
    if (rumor) handled.push(rumor.content);
  };
  assert.equal(await signer.ping(), 'pong');
  await assert.rejects(client.checkSigner());
  await new InboxBatch(store).run([wrap], receive);
  assert.equal(store.wraps.has(wrap.id), false);
  const restarted = restore();
  assert.equal(restarted.wraps.has(wrap.id), false);
  denied = 'sign';
  await assert.rejects(client.checkSigner());
  denied = '';
  await client.checkSigner();
  await new InboxBatch(restarted).run([wrap], receive);
  await new InboxBatch(restore()).run([wrap], receive);
  assert.deepEqual(handled, ['order']);
});

test('corrupt wraps are retired after a shared healthy probe, never during signer denial', async (t) => {
  const { store, restore } = fixture(t);
  let denied = true;
  let probes = 0;
  let decryptions = 0;
  const signer = {
    nip44Encrypt: async (pk, text) => {
      probes++;
      return nip44.encrypt(text, nip44.getConversationKey(merchantSk, pk));
    },
    nip44Decrypt: async (pk, data) => {
      decryptions++;
      // BunkerSigner forwards NIP-46 error strings without wrapping them.
      if (data === 'malformed') return Promise.reject('invalid MAC');
      if (denied && pk === merchantPk) throw Error('denied');
      return nip44.decrypt(data, nip44.getConversationKey(merchantSk, pk));
    },
    signEvent: async (template) => finalizeEvent(template, merchantSk),
  };
  const wraps = ['junk', 'malformed'].map((content) =>
    finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', merchantPk]],
        content,
      },
      generateSecretKey()
    )
  );
  const run = async (journal) => {
    const client = new NostrClient(signer, []);
    client.pubkey = merchantPk;
    await new InboxBatch(journal).run(wraps, (event) => client.unwrapGiftWrap(event));
  };
  await run(store);
  assert.equal(probes, 1);
  assert.equal(restore().wraps.size, 0);
  denied = false;
  await run(restore());
  assert.equal(probes, 2);
  assert.equal(restore().wraps.size, 2);
  const before = decryptions;
  await run(restore());
  assert.equal(decryptions, before);
});

test('a recovered signer can process deferred orders on the next poll', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1800000000000 });
  const client = new NostrClient({}, []);
  client.pool.querySync = async () => [{ id: 'deferred', created_at: 1800000000 }];
  let attempts = 0;
  const stop = client.subscribe({}, async () => {
    if (++attempts <= 3) throw new SignerTimeout();
  });
  await new Promise(setImmediate);
  const poll = async () => {
    t.mock.timers.tick(5000);
    await new Promise(setImmediate);
  };
  for (let i = 0; i < 4; i++) await poll();
  assert.equal(attempts, 3);
  stop.retryDeferred();
  await poll();
  await poll();
  await stop();
  assert.equal(attempts, 4);
});
