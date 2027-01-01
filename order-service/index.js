/**
 * Robotechy Order Processing Service
 *
 * Listens for NIP-17 gift-wrapped (kind 1059) commerce messages and:
 * 1. Unwraps each gift wrap to its inner Gamma Markets rumor (kind 16/17)
 * 2. Prices each order itself from the shop's signed catalog (the buyer's
 *    `amount` is only compared, never invoiced) and cancels orders that don't
 *    match (lib/pricing.js)
 * 3. Generates a Lightning invoice via LNURL-pay for the server-computed total,
 *    records it, and sends a gift-wrapped Kind 16 Type 2 payment request
 * 4. On gift-wrapped Kind 17 payment receipts, verifies the payment against the
 *    recorded invoice (preimage, plus LUD-21 verify when available) before
 *    sending a gift-wrapped "paid" status update (Kind 16 Type 3)
 *
 * All commerce traffic is NIP-17 end-to-end: customer PII rides inside the
 * encrypted wrap, never in plaintext public events.
 */

// Handle unhandled rejections from nostr-tools (relay errors). A flaky relay must
// never crash order processing — see lib/relayErrors.js for the classification.
process.on('unhandledRejection', (reason) => {
  if (isIgnorableRelayError(reason)) {
    console.warn('[Nostr] Ignoring relay rejection');
    return;
  }
  report('unhandled rejection', reason);
  process.exit(1);
});

import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { config } from './lib/config.js';
import { isIgnorableRelayError } from './lib/relayErrors.js';
import { loadShopSigner, deadline } from './lib/shopSigner.js';
import { NostrClient } from './lib/nostr.js';
import { ProcessedStore, validBuyer } from './lib/processedStore.js';
import { generateInvoice } from './lib/lightning.js';
import { startHealthMonitor } from './lib/lightningHealth.js';
import { writePaymentsStatus } from './lib/paymentsStatus.js';
import { loadCatalog } from './lib/catalog.js';
import { getSatsRates } from './lib/exchangeRate.js';
import { needsExchangeRates, priceOrder } from './lib/pricing.js';
import { decodeInvoice, verifyPayment, settledInvoice } from './lib/payment.js';
import {
  parseOrderEvent,
  parsePaymentReceipt,
  receiptDedupKey,
  createPaymentRequestEvent,
  createStatusUpdateEvent,
  ORDER_PROCESS_KIND,
  PAYMENT_RECEIPT_KIND,
  ORDER_MESSAGE_TYPE,
} from './lib/orderParser.js';

// NIP-59 gift wrap kind (transport for all NIP-17 commerce messages)
const GIFT_WRAP_KIND = 1059;

// Gift wraps use randomized past timestamps per NIP-59, so the subscription
// looks back 2 days to avoid missing any. The dedup store is pruned to the same
// window (anything older can no longer be re-fetched by the `since` filter).
const TWO_DAYS_IN_SECONDS = 2 * 24 * 60 * 60;

// Track processed orders/receipts to avoid duplicates. Persisted to disk so a
// restart doesn't re-process (and re-invoice) up to 2 days of historical gift
// wraps re-fetched by the lookback `since` filter.
let processedStore;
let stage = 'status volume';
function report(stage, error) {
  const name = ['TypeError', 'SyntaxError', 'RangeError', 'AbortError', 'TimeoutError'].includes(
    error?.name
  )
    ? error.name
    : 'Error';
  const code = [
    'ENOENT',
    'EACCES',
    'ENOSPC',
    'EROFS',
    'EISDIR',
    'STORE_INVALID',
    'STORE_WRITE',
    'WRONG_MERCHANT',
    'PAIRING_REFUSED',
    'SIGNER_TIMEOUT',
    'SIGNER_FAILURE',
  ].includes(error?.code)
    ? error.code
    : 'UNKNOWN';
  console.error('[Worker]', stage, name, code);
}

// Receipts currently being verified (LUD-21 polling takes a few seconds), so a
// duplicate gift wrap can't race the first through to a second confirmation.
const inFlightReceipts = new Set();

// Pricing needs the catalog from relays (and maybe exchange rates); retry a
// transient outage this many times before telling the buyer.
const PRICING_ATTEMPTS = 3;
const PRICING_RETRY_MS = 5000;

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lightning backend health (lib/lightningHealth.js), started by main(). Null
// when handleOrder is imported by tests, which then treat Lightning as healthy.
let lightningMonitor = null;

// Pricing inputs stay in memory. Journal only the order ID and buyer key.
// A restart recovers an interrupted cancellation without waiting for relay replay.
const pendingOrders = new Map();
const MAX_PENDING_ORDERS = 500;

async function deferOrder(order, pending, store, client) {
  if (!pending.has(order.orderId) && pending.size >= MAX_PENDING_ORDERS) {
    console.warn('[Order] Holding limit reached. Refusing new order.');
    await cancelOrder(order, 'the order queue is full', client, store);
    return;
  }
  pending.set(order.orderId, order);
  console.warn(`[Order] Lightning unavailable. Holding orders for retry (${pending.size} held).`);
}

/**
 * Re-run every held order once Lightning is healthy again. handleOrder's dedup
 * check (and the synchronous addOrder that follows it) guarantees each order is
 * invoiced at most once, even if the same order also arrives again meanwhile.
 */
export async function retryPendingOrders(nostrClient, deps = {}) {
  const pending = deps.pending ?? pendingOrders;
  if (pending.size === 0) return;
  console.log(`[Order] Lightning payments recovered - retrying ${pending.size} held order(s)`);
  const queue = [...pending.values()];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const order = queue.shift();
        // Another retry may already have claimed the same snapshot.
        if (pending.get(order.orderId) !== order) continue;
        try {
          await processOrder(order, nostrClient, deps);
        } catch (error) {
          report('held order', error);
        }
      }
    })
  );
}

/**
 * Format a human-readable note to ride inside the gift-wrapped payment request
 * rumor's `content` field (structured invoice data lives in the rumor tags).
 */
function formatInvoiceNote(orderId, amountSats) {
  const orderIdShort = orderId.slice(0, 8);
  return `⚡ Invoice for Order #${orderIdShort} - ${amountSats.toLocaleString()} sats. Pay the Lightning invoice to complete your order.`;
}

/**
 * Format the human-readable kind-14 chat note that carries the SAME BOLT11 as
 * the kind-16 payment-request card. Generic NIP-17 DM clients (0xchat, Amethyst's
 * DM view, etc.) only render kind-14 chat rumors — they can't draw a kind-16
 * marketplace order card — so without this the buyer never sees the invoice in
 * those clients. The raw BOLT11 is included on its own line so LN-aware clients
 * make it tappable. This is NOT a second invoice: it embeds the one invoice
 * `generateInvoice` returned, so it cannot diverge from the website invoice
 * (#7) — a single BOLT11 settles once, any second pay attempt simply fails.
 */
function formatInvoiceChatNote(orderId, amountSats, invoice) {
  const orderIdShort = orderId.slice(0, 8);
  return `⚡ Invoice for order #${orderIdShort} — ${amountSats.toLocaleString()} sats:\n${invoice}`;
}

/**
 * Format a human-readable thank-you note to ride inside the gift-wrapped status
 * update rumor's `content` field.
 */
function formatThankYouNote(orderId) {
  const orderIdShort = orderId.slice(0, 8);
  return `✅ Thank you for your order! Order #${orderIdShort} has been paid. We'll process it shortly and send shipping updates via Nostr.`;
}

/**
 * Buyer-readable note for an order the service won't invoice.
 */
function formatCancelNote(orderId, reason) {
  const orderIdShort = orderId.slice(0, 8);
  return `❌ We couldn't accept order #${orderIdShort}: ${reason}. You have not been charged. Please refresh the shop and place the order again.`;
}

/**
 * Neutral note when a receipt's preimage checked out but the Lightning provider
 * hasn't confirmed settlement. Never claims the order is paid.
 */
function formatUnconfirmedNote(orderId) {
  const orderIdShort = orderId.slice(0, 8);
  return `⏳ We received your payment receipt for order #${orderIdShort}, but couldn't confirm the payment with our Lightning provider yet. We'll check and follow up here.`;
}

/**
 * Tell the buyer an order was refused: a gift-wrapped Kind 16 Type 3
 * 'cancelled' status (the website's checkout shows its text) plus a readable
 * kind-14 copy for generic NIP-17 clients. No invoice exists for it.
 */
const sendingStatus = new Set();
async function sendStatus(client, store, id, action, initialNote) {
  if (sendingStatus.has(id) || action.state === 'received') return;
  sendingStatus.add(id);
  const { state, buyerPubkey } = action;
  const confirmed = state === 'confirmed';
  const note =
    initialNote ??
    (confirmed
      ? formatThankYouNote(id)
      : state === 'expired'
        ? `Order #${id.slice(0, 8)} was cancelled because invoice delivery timed out. Do not pay a previous invoice. If you already paid, contact the shop before reordering.`
        : formatCancelNote(
            id,
            state === 'interrupted' ? 'processing was interrupted' : 'we could not complete it'
          ));
  const current = () => !store.actions || store.actions.get(id)?.state === state;
  try {
    if (!current()) return;
    if (!action.statusSent) {
      await client.sendGiftWrap(
        buyerPubkey,
        createStatusUpdateEvent(id, buyerPubkey, confirmed ? 'confirmed' : 'cancelled', note)
      );
      store.markStatusSent?.(id, state);
    }
    if (!current()) return;
    await client.sendGiftWrap(buyerPubkey, {
      kind: 14,
      content: note,
      tags: [
        ['p', buyerPubkey],
        ['order', id],
      ],
    });
    store.finishStatus?.(id, state);
  } catch (error) {
    report('status delivery pending', error);
  } finally {
    sendingStatus.delete(id);
  }
}
async function cancelOrder(order, reason, nostrClient, store) {
  store.markCancelled?.(order.orderId, order.buyerPubkey);
  await sendStatus(
    nostrClient,
    store,
    order.orderId,
    { buyerPubkey: order.buyerPubkey, state: 'cancelled' },
    formatCancelNote(order.orderId, reason)
  );
}

/** Default catalog loader: the order's listings + all shipping options, verified. */
function defaultLoadCatalog(order, nostrClient, merchantPubkey) {
  const relays = [...new Set([...(nostrClient.relays || []), ...config.fallbackRelays])];
  return loadCatalog(nostrClient.pool, relays, order, merchantPubkey);
}

/**
 * Price an order from the verified catalog, retrying transient failures
 * (relay or exchange-rate outage). Returns priceOrder's verdict, or null when
 * the price couldn't be determined at all.
 */
async function priceWithRetry(
  order,
  nostrClient,
  { loadOrderCatalog, getRates, merchantPubkey, sleep, attempts }
) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let stage = 'catalogue lookup';
    try {
      const catalog = await loadOrderCatalog(order, nostrClient, merchantPubkey);
      stage = 'exchange rate lookup';
      const rates = needsExchangeRates(order, catalog) ? await getRates() : undefined;
      stage = 'price calculation';
      return priceOrder(order, catalog, { merchantPubkey, rates });
    } catch {
      console.warn(`[Order] Pricing attempt ${attempt}/${attempts} failed during ${stage}`);
      if (attempt < attempts) await sleep(PRICING_RETRY_MS * attempt);
    }
  }
  return null;
}

/**
 * Handle incoming order (Kind 16 Type 1)
 *
 * The order is priced HERE, from the shop's own signed catalog (see
 * lib/pricing.js): unknown or forged items, items by another author, bad or
 * excessive quantities and amounts that don't match the recomputed total are
 * cancelled with a readable reason instead of invoiced. Accepted orders are
 * invoiced for the SERVER-computed total; the buyer's `amount` tag is only
 * compared, never used. The issued invoice (payment hash, amount, LUD-21
 * verify URL) is persisted before it is sent, so a later receipt can be
 * checked against it.
 *
 * Generates exactly ONE Lightning invoice for the order and delivers that single
 * BOLT11 two ways, both gift-wrapped to the buyer: a Kind 16 Type 2 payment
 * request (the marketplace order card) AND a NIP-17 kind-14 chat note (a fallback
 * for generic DM clients that can't render the kind-16 card). Both carry the
 * IDENTICAL invoice and the same ['order', id] tag, so they can never diverge —
 * the invariant that fixes #7 (DM invoice diverging from the website invoice).
 * One BOLT11 settles once, so the kind-14 copy cannot enable double payment. No
 * separate NIP-04 DM is used. The regression test in test/single-invoice.test.js
 * locks this in.
 *
 * `generateInvoice` and `store` are injected (defaulting to the real LNURL
 * implementation and the module-level persisted dedup store) so the order flow
 * can be exercised hermetically in tests — no network and no disk writes — while
 * production keeps using the on-disk store. The test can then assert
 * `generateInvoice` is called exactly once with the returned BOLT11 ending up in
 * the payment-request event.
 *
 * @param {Omit<import('nostr-tools').Event, 'id'|'sig'>} event - inner order rumor
 * @param {NostrClient} nostrClient
 * @param {{
 *   generateInvoice?: typeof generateInvoice,
 *   store?: ProcessedStore,
 *   loadCatalog?: (order: object, nostrClient: NostrClient, merchantPubkey: string) => Promise<{ listings: Map<string, object>, shippingOptions: Map<string, object> }>,
 *   getRates?: typeof getSatsRates,
 *   decodeInvoice?: typeof decodeInvoice,
 *   merchantPubkey?: string,
 *   sleep?: (ms: number) => Promise<void>,
 *   pricingAttempts?: number,
 *   isLightningHealthy?: () => boolean,
 *   recheckLightning?: () => Promise<boolean>,
 *   pending?: Map<string, object>,
 * }} [deps]
 */
export async function handleOrder(event, nostrClient, deps) {
  const order = parseOrderEvent(event);
  if (order && validBuyer(order.buyerPubkey)) return processOrder(order, nostrClient, deps);
}

async function processOrder(
  order,
  nostrClient,
  {
    generateInvoice: genInvoice = generateInvoice,
    store = processedStore,
    loadCatalog: loadOrderCatalog = defaultLoadCatalog,
    getRates = getSatsRates,
    decodeInvoice: decode = decodeInvoice,
    merchantPubkey = nostrClient.pubkey,
    sleep = defaultSleep,
    pricingAttempts = PRICING_ATTEMPTS,
    isLightningHealthy = () => lightningMonitor?.isHealthy() ?? true,
    recheckLightning = () => lightningMonitor?.checkNow() ?? Promise.resolve(true),
    pending = pendingOrders,
  } = {}
) {
  // Skip if already processed (persisted across restarts to avoid re-invoicing).
  // An issued-invoice record outlives the 2-day dedup entry, so a replayed
  // order id is still recognised and never overwrites the original invoice.
  const held = pending.get(order.orderId);
  const resuming = held === order;
  if (
    (held && held !== order) ||
    (store.hasOrder(order.orderId) && !resuming) ||
    store.getInvoice?.(order.orderId)
  ) {
    console.log('[Order] Skipping duplicate order');
    return;
  }

  // Reserve before any await. Only the exact in-memory queue entry may resume.
  // A replayed wrap is a different object and cannot replace a pending order.
  if (!resuming) store.addOrder(order.orderId, order.buyerPubkey);
  if (!isLightningHealthy()) {
    return deferOrder(order, pending, store, nostrClient);
  }
  pending.delete(order.orderId);

  // Log only operational stages. Even short identifiers and error text may contain buyer input.
  console.log('[Order] New order received');

  // Price the order from the verified catalog; never trust the buyer's amount.
  const priced = await priceWithRetry(order, nostrClient, {
    loadOrderCatalog,
    getRates,
    merchantPubkey,
    sleep,
    attempts: pricingAttempts,
  });
  if (!priced) {
    await cancelOrder(order, "we couldn't check the current prices just now", nostrClient, store);
    return;
  }
  if (!priced.ok) {
    await cancelOrder(order, priced.reason, nostrClient, store);
    return;
  }
  const amount = priced.totalSats;
  let invoice;
  let invoiceStage = 'provider request';
  try {
    // Generate the Lightning invoice for the SERVER-computed amount.
    console.log('[Order] Generating invoice');
    const generated = await genInvoice(config.lightningAddress, amount);
    invoice = generated.invoice;

    // Bind the invoice to the order: its payment hash is what a receipt's
    // preimage must hash to. Refuse an invoice for a different amount (a
    // misbehaving provider).
    invoiceStage = 'invoice decoding';
    const { paymentHash, amountMsat } = decode(invoice);
    if (amountMsat !== amount * 1000) {
      invoiceStage = 'provider amount mismatch';
      throw new Error(
        `LNURL provider returned an invoice for ${amountMsat} msats, expected ${amount * 1000}`
      );
    }
    // Must be durable BEFORE the buyer can pay it, or their receipt could never
    // be verified. Throws if it can't be persisted, so nothing is sent.
    invoiceStage = 'invoice storage';
    store.addInvoice(order.orderId, {
      invoice,
      paymentHash,
      amountSats: amount,
      buyerPubkey: order.buyerPubkey,
      verifyUrl: generated.verify,
      deliveryPending: true,
    });
  } catch {
    console.error(`[Order] Invoice failed: ${invoiceStage}`);
    // Lightning may have gone down since the last health probe. If a fresh
    // probe agrees, hold the order for retry instead of cancelling it. No
    // invoice record was stored (addInvoice is the last step above), so the
    // retry can't double-invoice.
    if (!store.getInvoice?.(order.orderId) && !(await recheckLightning())) {
      return deferOrder(order, pending, store, nostrClient);
    }
    await cancelOrder(order, "we couldn't create a Lightning invoice just now", nostrClient, store);
    return;
  }

  await deliverInvoice(nostrClient, store, order.orderId, store.getInvoice(order.orderId));
}

// Persist the pending flag with the invoice before contacting the signer.
// Retry the original invoice on recovery, never create a replacement.
const delivering = new Set();
async function deliverInvoice(nostrClient, store, orderId, record) {
  if (delivering.has(orderId)) return;
  delivering.add(orderId);
  const { amountSats: amount, invoice, buyerPubkey } = record;
  const order = { orderId, buyerPubkey };
  try {
    // Build the Kind 16 Type 2 payment request rumor and gift-wrap it to the buyer.
    // The structured invoice data lives in the rumor tags; we fold a human-readable
    // note into the content. No plaintext event and no NIP-04 DM are published -
    // the whole payment request rides inside the encrypted NIP-17 gift wrap.
    const paymentRequestRumor = createPaymentRequestEvent(
      order.orderId,
      order.buyerPubkey,
      amount,
      invoice
    );
    // Preserve the inner message IDs through missed ACKs and restarts.
    paymentRequestRumor.created_at = record.createdAt;
    paymentRequestRumor.content = formatInvoiceNote(order.orderId, amount);

    console.log(`[Order] Sending gift-wrapped payment request to buyer...`);
    if (!record.cardDelivered) {
      await nostrClient.sendGiftWrap(order.buyerPubkey, paymentRequestRumor);
      store.markCardDelivered?.(orderId);
    }
    // ALSO deliver the SAME invoice as a gift-wrapped NIP-17 kind-14 chat note.
    // Generic NIP-17 clients (0xchat, Amethyst DM view) can't render the kind-16
    // order card, so they'd never show the invoice; the kind-14 fallback makes the
    // raw BOLT11 visible (and tappable) there. Crucially it reuses `invoice` — the
    // one and only invoice generated above — and carries the SAME ['order', id]
    // tag as the kind-16 event so rich clients can correlate/dedupe the two. This
    // is safe re #7: one BOLT11 settles once; a second pay attempt simply fails.
    const invoiceChatRumor = {
      created_at: record.createdAt,
      kind: 14,
      content: formatInvoiceChatNote(order.orderId, amount, invoice),
      tags: [
        ['p', order.buyerPubkey],
        ['order', order.orderId],
      ],
    };

    if (store.getInvoice(orderId)?.paidAt) return;
    console.log('[Order] Sending gift-wrapped kind-14 invoice note to buyer...');
    await nostrClient.sendGiftWrap(order.buyerPubkey, invoiceChatRumor);

    store.markDelivered?.(orderId);
    console.log('[Order] Payment request sent');
  } catch {
    console.error('[Order] Payment message delivery incomplete');
  } finally {
    delivering.delete(orderId);
  }
}

/**
 * Handle payment receipt (Kind 17)
 *
 * A receipt is buyer-supplied, so it is checked against the invoice this
 * service issued for the order (lib/payment.js verifyPayment) before anything
 * says "paid":
 *   - the order must have our recorded invoice, and the receipt must come from
 *     that order's buyer
 *   - the receipt's invoice (when present) must be ours
 *   - sha256(preimage) must equal our invoice's payment hash
 *   - when the provider gave a LUD-21 verify URL, it must report settled
 * Bogus receipts are logged and get no reply. A receipt the provider hasn't
 * confirmed gets a neutral note. Only the result of checking the preimage
 * is persisted, so heartbeat verification survives a restart.
 *
 * @param {Omit<import('nostr-tools').Event, 'id'|'sig'>} event - inner receipt rumor
 * @param {NostrClient} nostrClient
 * @param {{ store?: ProcessedStore, verify?: Parameters<typeof verifyPayment>[2] }} [deps]
 */
export async function handlePaymentReceipt(
  event,
  nostrClient,
  { store = processedStore, verify: verifyDeps } = {}
) {
  const receipt = parsePaymentReceipt(event);
  if (!receipt) {
    return;
  }

  // Dedup on a STABLE key. `event` here is the inner NIP-17 rumor, which is
  // intentionally unsigned (no `id`) - keying on `event.id` would be `undefined`
  // for every receipt. `${orderId}:${preimage}` is the payment identity.
  const receiptKey = receiptDedupKey(receipt);
  if (store.hasReceipt(receiptKey) || inFlightReceipts.has(receiptKey)) {
    console.log('[Payment] Skipping duplicate receipt');
    return;
  }
  inFlightReceipts.add(receiptKey);

  try {
    console.log('[Payment] Receipt received');

    const record = store.getInvoice(receipt.orderId);
    let rejection = null;
    if (!record) rejection = 'no invoice was issued for this order';
    else if (record.paidAt) rejection = 'the order is already confirmed';
    else if (receipt.buyerPubkey !== record.buyerPubkey) rejection = 'sender is not the buyer';

    const result = rejection
      ? { status: 'invalid', reason: rejection }
      : await verifyPayment(record, receipt, verifyDeps);

    if (result.status === 'invalid') {
      console.warn('[Payment] Ignoring invalid receipt');
      store.addReceipt(receiptKey);
      return;
    }

    if (result.status === 'unsettled') {
      // verifyPayment has checked the preimage. Keep only this fact, never the proof.
      if (store.getInvoice(receipt.orderId)?.paidAt) return;
      store.markReceiptVerified?.(receipt.orderId);
      console.warn('[Payment] Receipt not confirmed');
      try {
        await nostrClient.sendGiftWrap(receipt.buyerPubkey, {
          kind: 14,
          content: formatUnconfirmedNote(receipt.orderId),
          tags: [
            ['p', receipt.buyerPubkey],
            ['order', receipt.orderId],
          ],
        });
      } catch {
        console.warn('[Payment] Failed to send unconfirmed-payment note (non-fatal)');
      }
      return;
    }

    if (store.getInvoice(receipt.orderId)?.paidAt) return;
    store.markPaid(receipt.orderId);
    store.addReceipt(receiptKey);
    await sendStatus(nostrClient, store, receipt.orderId, {
      buyerPubkey: receipt.buyerPubkey,
      state: 'confirmed',
    });
  } finally {
    inFlightReceipts.delete(receiptKey);
  }
}

// Rotate a bounded batch across heartbeats, including old invoices that may
// settle late. The first check after a restart also covers generic wallet users.
const nextCheck = new WeakMap();
export async function recheckSettlements(client, store = processedStore, deps) {
  const unpaid = [...store.invoices].filter(([, r]) => r.verifyUrl && !r.paidAt);
  if (!unpaid.length) return;
  const offset = (nextCheck.get(store) || 0) % unpaid.length;
  const queue = unpaid.slice(offset).concat(unpaid.slice(0, offset)).slice(0, 24);
  nextCheck.set(store, offset + queue.length);
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const [id, record] = queue.shift();
        if (!(await settledInvoice(record, deps)) || store.getInvoice(id)?.paidAt) continue;
        store.markPaid(id);
        await sendStatus(client, store, id, {
          buyerPubkey: record.buyerPubkey,
          state: 'confirmed',
        });
      }
    })
  );
}

export async function retryDeliveries(client, store = processedStore) {
  for (const [id, record] of store.invoices) {
    if (!record.deliveryPending || record.paidAt || delivering.has(id)) continue;
    if (Date.now() / 1000 - record.createdAt >= 900) {
      // A missing chat copy is not grounds to cancel a delivered order card.
      if (record.cardDelivered) store.markDelivered(id);
      else store.markDeliveryExpired(id);
      continue;
    }
    await deliverInvoice(client, store, id, record);
  }
  for (const [id, action] of store.actions ?? []) await sendStatus(client, store, id, action);
}

async function main() {
  console.log('='.repeat(50));
  console.log('Robotechy Order Processing Service');
  console.log('='.repeat(50));

  if (!writePaymentsStatus({ healthy: false })) throw Error('Status volume unavailable');
  stage = 'order store';
  processedStore = new ProcessedStore(undefined, TWO_DAYS_IN_SECONDS);
  processedStore.save(); // Prove the deployed UID can commit before accepting an order.
  stage = 'shop signer';
  const signer = await loadShopSigner();
  stage = 'relay setup';
  const nostrClient = new NostrClient(signer, config.fallbackRelays);
  await nostrClient.init();
  stage = 'lightning monitor';
  const jobs = new Set();
  let stopping = false,
    misses = 0,
    recovering = false,
    heartbeatTimer;
  const track = (job) => {
    jobs.add(job);
    job.catch((error) => report('background recovery', error)).finally(() => jobs.delete(job));
  };
  lightningMonitor = startHealthMonitor(config.lightningAddress, {
    onChange: (status) => {
      if (stopping) return;
      if (status.healthy) track(retryPendingOrders(nostrClient));
      else writePaymentsStatus(status);
    },
  });
  await lightningMonitor.ready;
  const heartbeat = async () => {
    if (processedStore.failed) {
      report('order store', { code: 'STORE_WRITE' });
      return shutdown(1);
    }
    try {
      await deadline(signer.ping(), 15000);
      misses = 0;
    } catch (error) {
      report('signer heartbeat', error);
      writePaymentsStatus({ healthy: false });
      if (++misses >= 3) return shutdown(1);
    }
    if (stopping) return;
    if (!misses) {
      writePaymentsStatus({ healthy: lightningMonitor.isHealthy() });
      if (!recovering) {
        recovering = true;
        track(
          (async () => {
            try {
              await recheckSettlements(nostrClient);
              if (!stopping) await retryDeliveries(nostrClient);
            } finally {
              recovering = false;
            }
          })()
        );
      }
    }
    heartbeatTimer = setTimeout(heartbeat, misses ? 15000 : 60000);
    heartbeatTimer.unref();
  };

  console.log('\n[Startup] ✓ Service ready - listening for orders\n');
  console.log('-'.repeat(50));

  // Subscribe to NIP-17 gift wraps (kind 1059) addressed to the merchant.
  // A single subscription carries every commerce message; we unwrap each gift
  // wrap and dispatch by the inner rumor's kind/type. (Gift wraps use randomized
  // past timestamps per NIP-59, so look back 2 days to avoid missing any.)
  const giftWrapFilter = {
    kinds: [GIFT_WRAP_KIND],
    '#p': [nostrClient.pubkey],
    since: Math.floor(Date.now() / 1000) - TWO_DAYS_IN_SECONDS,
  };

  // Start polling for gift wraps, unwrap, and dispatch by inner rumor kind/type.
  const unsubGiftWraps = nostrClient.subscribe(
    giftWrapFilter,
    async (giftWrap) => {
      if (processedStore.failed) throw Error('Order storage unavailable');
      const rumor = await nostrClient.unwrapGiftWrap(giftWrap);
      if (!rumor) {
        return; // Not decryptable / not authenticated / not for us
      }

      // The rumor is buyer-controlled JSON: drop malformed tags so a bad entry
      // can't throw, and catch handler failures so one poisoned wrap can't exit
      // the process (it would be re-fetched on restart and crash-loop).
      rumor.tags = Array.isArray(rumor.tags) ? rumor.tags.filter(Array.isArray) : [];
      const typeTag = rumor.tags.find((t) => t[0] === 'type');

      if (rumor.kind === ORDER_PROCESS_KIND && typeTag?.[1] === ORDER_MESSAGE_TYPE.ORDER_CREATION) {
        return handleOrder(rumor, nostrClient);
      } else if (rumor.kind === PAYMENT_RECEIPT_KIND) {
        return handlePaymentReceipt(rumor, nostrClient);
      } else {
        console.log('[Nostr] Ignoring non-commerce gift wrap');
      }
    },
    5000,
    TWO_DAYS_IN_SECONDS,
    processedStore
  );

  async function shutdown(code) {
    if (stopping) return;
    stopping = true;
    clearTimeout(heartbeatTimer);
    writePaymentsStatus({ healthy: false });
    lightningMonitor?.stop();
    const polling = unsubGiftWraps();
    // Stop admitting work, let ongoing writes and deliveries drain. Unfinished
    // transitions are recovered from the durable journal on the next start.
    await Promise.race([Promise.allSettled([polling, ...jobs]), defaultSleep(20000)]);
    await deadline(Promise.resolve(nostrClient.close()), 3000).catch(() => {});
    process.exit(code);
  }
  process.on('SIGINT', () => void shutdown(0));
  process.on('SIGTERM', () => void shutdown(0));
  void heartbeat();

  // Keep alive
  console.log('[Service] Waiting for orders... (Ctrl+C to stop)\n');
}

// Run — but only when executed directly (`node index.js`), not when this module
// is imported (e.g. by the regression test, which imports `handleOrder`). Guard
// with an entry-point check so importing the module has no network/relay side
// effects. `resolve()` makes the script path absolute first (Node already gives
// an absolute argv[1] for the main module, but resolving is a defensive no-op
// that keeps pathToFileURL correct even if argv[1] were ever relative).
const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntryPoint) {
  main().catch((error) => {
    report(stage, error);
    process.exit(1);
  });
}
