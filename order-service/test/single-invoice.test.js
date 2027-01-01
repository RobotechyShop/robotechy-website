/**
 * Regression test for issue #7:
 *   "DM invoice may be different from website invoice (double payment possible)."
 *
 * The OLD architecture sent TWO independently-generated invoices for one order —
 * a Kind 16 Type 2 payment request (shown on the website) AND a separate NIP-04
 * (kind 4) DM invoice (`formatInvoiceDM`). Those two BOLT11 strings could diverge,
 * letting a buyer pay both and lose funds (double payment).
 *
 * The current `handleOrder` fixes this by generating exactly ONE invoice and
 * delivering that single BOLT11 two ways, both gift-wrapped to the buyer:
 *   - a Kind 16 Type 2 payment-request card (rich marketplace clients / website)
 *   - a NIP-17 kind-14 chat note carrying the SAME BOLT11 (a fallback so generic
 *     DM clients that can't render the kind-16 card still show the invoice)
 * Both copies embed the IDENTICAL invoice and the same ['order', id] tag, so they
 * can never diverge — and one BOLT11 settles only once, so the second copy cannot
 * enable double payment. No NIP-04 (kind 4) DM is used. This test locks that
 * invariant in so it cannot silently regress.
 *
 * Hermetic: the Lightning provider (`generateInvoice`) is injected as a spy, the
 * relay/publish layer is a fake `nostrClient`, the catalog is a signed fixture
 * (test/helpers/shop.js) priced at fixed rates, and the dedup store is an in-memory
 * stub except for one retry test using a fresh temporary store. No network or
 * production payment records are needed.
 *
 * Runs on Node's built-in test runner (no extra deps): `node --test`.
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProcessedStore } from '../lib/processedStore.js';

process.env.LIGHTNING_ADDRESS ||= 'robotechy@example.com';

const { handleOrder, retryPendingOrders, retryDeliveries } = await import('../index.js');
const { memoryStore, merchantPk, orderRumor, RATES, shopCatalog } =
  await import('./helpers/shop.js');

// The signed fixture catalog prices one medallion + UK shipping at 81,250 sats.
const ORDER_SATS = 81_250;

// A recognisable BOLT11 the injected provider returns. The test asserts THIS
// exact string is the one embedded in the payment-request event (the invoice the
// website displays) — i.e. there is only one invoice, end to end.
const FAKE_BOLT11 = 'lnbc50u1pregress0nlysingleinvoiceeverpay1tothiswebsiteinvoiceandnodmcopy';

/** A 32-byte hex pubkey (buyer identity for the order rumor). */
function randomPubkey() {
  return randomBytes(32).toString('hex');
}

/**
 * Build a Kind 16 Type 1 order rumor against the signed fixture catalog — the
 * unsigned inner event that `unwrapGiftWrap` hands to `handleOrder`. A fresh
 * `orderId` per call keeps independent orders from colliding in the store.
 */
function buildOrderRumor({ buyerPubkey = randomPubkey() } = {}) {
  return orderRumor({ buyerPubkey, amount: ORDER_SATS });
}

/**
 * Build a fake NostrClient that records every gift wrap and DM instead of
 * touching the network. `sendDM` is present (so a regressed code path that calls
 * it would be caught) but must NOT be invoked by the order flow.
 */
function buildFakeNostrClient() {
  const giftWraps = [];
  const dms = [];
  return {
    pubkey: merchantPk,
    giftWraps,
    dms,
    async sendGiftWrap(recipientPubkey, rumor) {
      giftWraps.push({ recipientPubkey, rumor });
    },
    async sendDM(recipientPubkey, content) {
      dms.push({ recipientPubkey, content });
    },
  };
}

/** A spy wrapping the Lightning provider: counts calls and records arguments. */
function buildGenerateInvoiceSpy(returnValue = FAKE_BOLT11) {
  const calls = [];
  const fn = async (...args) => {
    calls.push(args);
    return { invoice: returnValue };
  };
  fn.calls = calls;
  return fn;
}

/** Pull the `['payment', 'lightning', <bolt11>]` tag out of an event. */
function paymentTagOf(rumor) {
  return rumor.tags.find((t) => t[0] === 'payment');
}

/** Pull the single-valued tag (e.g. 'type', 'order', 'amount') from an event. */
function tagValue(rumor, name) {
  return rumor.tags.find((t) => t[0] === name)?.[1];
}

/** The gift-wrapped rumors of a given kind that were sent. */
function giftWrapsOfKind(client, kind) {
  return client.giftWraps.filter((g) => g.rumor.kind === kind);
}

/**
 * handleOrder deps: the spy, an in-memory store (never touches the on-disk
 * `.processed.json`), the signed fixture catalog, fixed rates, and a decoder
 * stub (the recognisable fake BOLT11 isn't a real invoice).
 */
function deps() {
  return {
    generateInvoice: generateInvoiceSpy,
    store,
    loadCatalog: async () => shopCatalog(),
    getRates: async () => RATES,
    decodeInvoice: () => ({ paymentHash: 'ab'.repeat(32), amountMsat: ORDER_SATS * 1000 }),
  };
}

let nostrClient;
let generateInvoiceSpy;
let store;

beforeEach(() => {
  nostrClient = buildFakeNostrClient();
  generateInvoiceSpy = buildGenerateInvoiceSpy();
  store = memoryStore();
});

test('checkout and error logs exclude private order data', async (t) => {
  const output = [];
  for (const level of ['log', 'warn', 'error']) {
    t.mock.method(console, level, (...args) => output.push(args.join(' ')));
  }
  const order = buildOrderRumor();
  order.tags.push(['phone', 'private-phone']);
  await handleOrder(order, nostrClient, deps());
  assert.equal(generateInvoiceSpy.calls.length, 1);
  await handleOrder(order, nostrClient, deps());
  await handleOrder(orderRumor({ amount: 'invalid-private-amount' }), nostrClient, deps());
  await handleOrder(buildOrderRumor(), nostrClient, {
    ...deps(),
    generateInvoice: async () => { throw new Error('private-provider-response'); },
    recheckLightning: async () => true,
  });
  const logs = output.join('\n');
  assert.match(logs, /Invoice failed: provider request/);
  for (const value of [
    tagValue(order, 'address'), tagValue(order, 'email'), tagValue(order, 'phone'),
    order.content, order.pubkey.slice(0, 8), tagValue(order, 'order').slice(0, 8),
    String(ORDER_SATS), 'invalid-private-amount', 'private-provider-response', FAKE_BOLT11,
  ]) {
    assert.ok(typeof value === 'string' && value.length > 0);
    assert.ok(!logs.includes(value), 'customer data appeared in service logs');
  }
});

test('generateInvoice is called exactly once for a single order', async () => {
  const order = buildOrderRumor();
  await handleOrder(order, nostrClient, deps());

  assert.equal(
    generateInvoiceSpy.calls.length,
    1,
    'exactly one invoice must be generated per order (no second invoice)'
  );
  // ...and it is generated for the amount alone.
  const [, amountArg, orderIdArg] = generateInvoiceSpy.calls[0];
  assert.equal(amountArg, ORDER_SATS, 'invoice generated for the server-priced amount');
  assert.equal(orderIdArg, undefined, 'no buyer reference reaches the provider');
});

test('the kind-16 card and the kind-14 note both carry the IDENTICAL invoice generateInvoice returned', async () => {
  const order = buildOrderRumor();
  await handleOrder(order, nostrClient, deps());

  // The kind-16 Type 2 payment-request card.
  const cards = giftWrapsOfKind(nostrClient, 16);
  assert.equal(cards.length, 1, 'exactly one kind-16 payment-request card sent');
  const card = cards[0].rumor;
  assert.equal(tagValue(card, 'type'), '2', 'Kind 16 Type 2 = payment request');
  const paymentTag = paymentTagOf(card);
  assert.ok(paymentTag, 'payment-request card has a payment tag');
  assert.equal(paymentTag[1], 'lightning', 'payment method is lightning');
  assert.equal(
    paymentTag[2],
    FAKE_BOLT11,
    'the card invoice is the one and only invoice generateInvoice returned'
  );

  // The kind-14 chat-note fallback.
  const notes = giftWrapsOfKind(nostrClient, 14);
  assert.equal(notes.length, 1, 'exactly one kind-14 invoice note sent');
  const note = notes[0].rumor;
  // The crux of #7: the kind-14 note embeds the EXACT same BOLT11 as the card —
  // one invoice, two surfaces, so they can never diverge.
  assert.ok(
    note.content.includes(FAKE_BOLT11),
    'the kind-14 note content carries the same BOLT11 as the card'
  );
  assert.equal(
    paymentTag[2],
    FAKE_BOLT11,
    'card and note reference one and the same invoice (no second generateInvoice call)'
  );
});

test('the kind-14 note carries the SAME ["order", id] tag as the kind-16 card (correlatable/dedupable)', async () => {
  const order = buildOrderRumor();
  await handleOrder(order, nostrClient, deps());

  const card = giftWrapsOfKind(nostrClient, 16)[0].rumor;
  const note = giftWrapsOfKind(nostrClient, 14)[0].rumor;

  const orderId = tagValue(order, 'order');
  assert.equal(tagValue(card, 'order'), orderId, 'card carries the order id');
  assert.equal(tagValue(note, 'order'), orderId, 'note carries the SAME order id');
  // A client renders the card and suppresses the note by matching this tag.
  assert.equal(
    tagValue(note, 'order'),
    tagValue(card, 'order'),
    'card and note share an identical order tag so clients can dedupe at render time'
  );
});

test('exactly two gift wraps (one kind-16, one kind-14) go to the buyer, and NO kind-4 NIP-04 DM is used', async () => {
  const buyerPubkey = randomPubkey();
  const order = buildOrderRumor({ buyerPubkey });
  await handleOrder(order, nostrClient, deps());

  assert.equal(
    nostrClient.giftWraps.length,
    2,
    'exactly two gift wraps sent for the initial request'
  );
  assert.equal(giftWrapsOfKind(nostrClient, 16).length, 1, 'one kind-16 card');
  assert.equal(giftWrapsOfKind(nostrClient, 14).length, 1, 'one kind-14 note');
  for (const { recipientPubkey } of nostrClient.giftWraps) {
    assert.equal(recipientPubkey, buyerPubkey, 'both gift wraps go to the buyer');
  }

  // The old failure mode — a separate NIP-04 (kind 4) invoice DM — must be gone.
  assert.equal(nostrClient.dms.length, 0, 'no NIP-04 (kind 4) DM is sent');
});

test('a lost buyer ACK retries one encrypted invoice, never the order', async () => {
  const { generateSecretKey, getPublicKey, nip59 } = await import('nostr-tools');
  const { NostrClient } = await import('../lib/nostr.js');
  const { merchantSk } = await import('./helpers/shop.js');
  const buyerKey = generateSecretKey();
  const buyer = getPublicKey(buyerKey);
  const order = buildOrderRumor({ buyerPubkey: buyer });
  const { finalizeEvent, nip44 } = await import('nostr-tools');
  const client = new NostrClient({
    signEvent: async (template) => finalizeEvent(template, merchantSk),
    nip44Encrypt: async (pk, text) => nip44.encrypt(text, nip44.getConversationKey(merchantSk, pk)),
    nip44Decrypt: async (pk, text) => nip44.decrypt(text, nip44.getConversationKey(merchantSk, pk)),
  }, []);
  client.pubkey = merchantPk;
  client.relays = ['wss://example.invalid'];
  client.inbox = async () => [];
  const events = [];
  client.pool.publish = (_urls, wrap) => {
    events.push(wrap);
    return [events.length === 1 ? Promise.reject(Error('lost ACK')) : Promise.resolve('ok')];
  };
  await handleOrder(order, client, deps());
  await handleOrder(order, client, deps());
  assert.equal(generateInvoiceSpy.calls.length, 1);
  assert.equal(events.length, 5);
  assert.equal(events[0].id, events[1].id);
  const card = nip59.unwrapEvent(events[0], buyerKey);
  assert.equal(card.kind, 16);
  assert.equal(card.tags.find(([name]) => name === 'payment')[2], FAKE_BOLT11);
  assert.deepEqual(nip59.unwrapEvent(events[2], merchantSk), card);
  assert.equal(await client.unwrapGiftWrap(events[2]), null);
});

test('two lost card ACKs still deliver chat and recover the same invoice on replay', async () => {
  const { generateSecretKey, getPublicKey, nip59 } = await import('nostr-tools');
  const { NostrClient } = await import('../lib/nostr.js');
  const { merchantSk } = await import('./helpers/shop.js');
  const buyerKey = generateSecretKey();
  const buyer = getPublicKey(buyerKey);
  const order = buildOrderRumor({ buyerPubkey: buyer });
  const { finalizeEvent, nip44 } = await import('nostr-tools');
  const client = new NostrClient({
    signEvent: async (template) => finalizeEvent(template, merchantSk),
    nip44Encrypt: async (pk, text) => nip44.encrypt(text, nip44.getConversationKey(merchantSk, pk)),
    nip44Decrypt: async (pk, text) => nip44.decrypt(text, nip44.getConversationKey(merchantSk, pk)),
  }, []);
  client.pubkey = merchantPk;
  client.relays = ['wss://example.invalid'];
  client.inbox = async () => [];
  const events = [];
  client.pool.publish = (_urls, wrap) => {
    events.push(wrap);
    return [events.length <= 2 ? Promise.reject(Error('lost ACK')) : Promise.resolve('ok')];
  };
  await handleOrder(order, client, deps());
  assert.equal(events.length, 4);
  assert.equal(events[0].id, events[1].id);
  const chat = nip59.unwrapEvent(events[2], buyerKey);
  assert.equal(chat.kind, 14);
  assert.ok(chat.content.includes(FAKE_BOLT11));
  await handleOrder({ ...order, pubkey: getPublicKey(generateSecretKey()) }, client, deps());
  assert.equal(events.length, 4, 'another buyer cannot trigger a resend');
  await Promise.all([handleOrder(order, client, deps()), handleOrder(order, client, deps())]);
  assert.equal(generateInvoiceSpy.calls.length, 1);
  assert.equal(events.length, 6);
  const card = nip59.unwrapEvent(events[4], buyerKey);
  assert.equal(card.kind, 16);
  assert.equal(paymentTagOf(card)[2], FAKE_BOLT11);
  assert.deepEqual(nip59.unwrapEvent(events[0], buyerKey), card);
  assert.deepEqual(nip59.unwrapEvent(events[5], merchantSk), card);
});

test('a duplicate order is skipped — no second invoice and no further gift wraps', async () => {
  const order = buildOrderRumor();
  await handleOrder(order, nostrClient, deps());
  // Replay the exact same order (same order id) — the persistent dedup store
  // must short-circuit it, so no further invoice is generated and nothing resent.
  await handleOrder(order, nostrClient, deps());

  assert.equal(
    generateInvoiceSpy.calls.length,
    1,
    'a replayed order must not generate a second invoice'
  );
  assert.equal(
    nostrClient.giftWraps.length,
    2,
    'a replayed order must not send any further gift wraps (still just the original card + note)'
  );
});

test('retries retain only the destination country from the address and keep contact fields off disk', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'checkout-privacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const order = orderRumor({ amount: ORDER_SATS, country: null });
  order.tags.push(['phone', 'private-phone'], ['name', 'private-name']);
  const pending = new Map();
  const options = { ...deps(), pending, store: new ProcessedStore(file) };
  await handleOrder(order, nostrClient, { ...options, isLightningHealthy: () => false });
  const held = pending.get(tagValue(order, 'order'));
  const sensitive = ['private-phone', 'private-name', tagValue(order, 'email'),
    tagValue(order, 'address'), order.content];
  assert.equal(held.countryCode, 'GB', 'legacy country inferred before discarding the address');
  assert.deepEqual(Object.keys(held).sort(),
    ['amount', 'buyerPubkey', 'countryCode', 'items', 'orderId', 'shippingRef']);
  await retryPendingOrders(nostrClient, options);
  assert.equal(generateInvoiceSpy.calls.length, 1);
  const raw = readFileSync(file, 'utf8');
  for (const value of sensitive) {
    assert.ok(!JSON.stringify(held).includes(value));
    assert.ok(!raw.includes(value));
  }
  const restored = new ProcessedStore(file);
  assert.ok(restored.getInvoice(tagValue(order, 'order')));
  await handleOrder(order, nostrClient, { ...options, store: restored });
  assert.equal(generateInvoiceSpy.calls.length, 1);
});

test('Lightning down: reserve the held order ID before invoicing', async () => {
  const order = buildOrderRumor();
  const pending = new Map();
  await handleOrder(order, nostrClient, { ...deps(), isLightningHealthy: () => false, pending });

  assert.equal(generateInvoiceSpy.calls.length, 0, 'no invoice while Lightning is down');
  assert.equal(nostrClient.giftWraps.length, 0, 'nothing sent (no cancellation either)');
  const orderId = tagValue(order, 'order');
  assert.equal(store.hasOrder(orderId), true, 'reserved against replay during the outage');
  assert.equal(pending.size, 1, 'held for retry');

  // Recovery: retrying the held order invoices it exactly once, even if the same
  // order also arrives again at the same moment.
  const healthy = { ...deps(), isLightningHealthy: () => true, pending };
  await Promise.all([
    retryPendingOrders(nostrClient, healthy),
    handleOrder(order, nostrClient, healthy),
  ]);

  assert.equal(pending.size, 0);
  assert.equal(generateInvoiceSpy.calls.length, 1, 'invoiced exactly once on recovery');
  assert.equal(giftWrapsOfKind(nostrClient, 16).length, 1);
  assert.equal(store.hasOrder(orderId), true);
});

test('Lightning fails mid-order: a failed probe holds the order instead of cancelling it', async () => {
  const order = buildOrderRumor();
  const pending = new Map();
  const failing = async () => {
    throw new Error('fetch failed');
  };
  await handleOrder(order, nostrClient, {
    ...deps(),
    generateInvoice: failing,
    recheckLightning: async () => false,
    pending,
  });
  assert.equal(nostrClient.giftWraps.length, 0, 'no cancellation sent');
  assert.equal(store.hasOrder(tagValue(order, 'order')), true);
  assert.equal(pending.size, 1);
  assert.equal(pending.get(tagValue(order, 'order')).countryCode, 'GB');
  assert.ok(!JSON.stringify([...pending.values()]).includes(tagValue(order, 'address')));
});

test('invoice failure while Lightning is healthy still cancels the order', async () => {
  const order = buildOrderRumor();
  const pending = new Map();
  await handleOrder(order, nostrClient, {
    ...deps(),
    generateInvoice: async () => {
      throw new Error('amount below minimum');
    },
    recheckLightning: async () => true,
    pending,
  });
  assert.equal(pending.size, 0);
  const statuses = giftWrapsOfKind(nostrClient, 16);
  assert.equal(statuses.length, 1);
  assert.equal(tagValue(statuses[0].rumor, 'status'), 'cancelled');
});

test('signer recovery delivers the pending invoice without creating another', async () => {
  const order = buildOrderRumor();
  const failed = { ...nostrClient, sendGiftWrap: async () => { throw new Error('offline'); } };
  await handleOrder(order, failed, deps());
  const id = tagValue(order, 'order');
  const record = store.getInvoice(id);
  assert.equal(record.deliveryPending, true);
  await retryDeliveries(nostrClient, store);
  await retryDeliveries(nostrClient, store);
  await handleOrder(order, nostrClient, deps());
  assert.equal(generateInvoiceSpy.calls.length, 1);
  assert.equal(giftWrapsOfKind(nostrClient, 16).length, 1);
  assert.ok(giftWrapsOfKind(nostrClient, 14)[0].rumor.content.includes(FAKE_BOLT11));
});

test('a failed readable copy retries only the note without repeating the card', async () => {
  const order = buildOrderRumor();
  const send = nostrClient.sendGiftWrap;
  const failNote = { ...nostrClient, sendGiftWrap: async (pk, rumor) => {
    if (rumor.kind === 14) throw new Error('offline');
    return send(pk, rumor);
  }};
  await handleOrder(order, failNote, deps());
  const id = tagValue(order, 'order');
  const record = store.getInvoice(id);
  assert.equal(record.cardDelivered,true);
  await retryDeliveries(nostrClient, store);
  assert.equal(giftWrapsOfKind(nostrClient,16).length,1);
  assert.equal(giftWrapsOfKind(nostrClient,14).length,1);
  assert.equal(store.getInvoice(id).deliveryPending, false);
});
