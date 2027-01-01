/**
 * Persistent dedup store for processed orders and payment receipts.
 *
 * The service starts with `since: now - 2 days` (NIP-59 randomizes gift-wrap
 * `created_at` up to 2 days in the past), so on every restart it re-fetches up
 * to 2 days of historical gift wraps. With in-memory-only tracking that means
 * already-processed orders would be re-processed after a restart, firing
 * duplicate invoices. This store persists the processed IDs to a small JSON file
 * on disk (gitignored, next to the service) and loads them on startup, so a
 * previously processed order/receipt is never processed twice.
 *
 * Entries are pruned to the lookback window: anything older than `maxAgeSeconds`
 * can no longer be re-fetched by the `since` filter, so it is safe to drop and
 * keeps the file bounded.
 */

import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Default location: order-service/data/.processed.json (gitignored). The store
// lives in a dedicated data/ directory — not next to the code — so a Docker
// deployment can mount a volume at that directory and the dedup state survives
// container REBUILDS, not just restarts. (Without the volume, every rebuild
// wiped the store and re-invoiced up to 2 days of orders — buyers received
// duplicate payment-request DMs after each deploy.) Override with
// PROCESSED_STORE_PATH for non-default layouts.
/**
 * Issued invoices are kept longer than the dedup entries: a buyer may pay (and
 * send the receipt) well after the order arrived, and the record is what the
 * receipt is checked against.
 */
export const INVOICE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

// Only payment and retry fields survive a legacy import. Never copy
// unrecognised fields into the next snapshot or an in-memory retry.
const invoiceFields = [
  'invoice',
  'paymentHash',
  'amountSats',
  'buyerPubkey',
  'createdAt',
  'paidAt',
  'verifyUrl',
  'deliveryExpired',
  'deliveryPending',
  'cardDelivered',
  'chatDelivered',
  'receiptVerified',
  'expiryNotified',
];
export function validBuyer(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

const actionFields = ['buyerPubkey', 'state', 'statusSent'];

function selectFields(record, fields) {
  return Object.fromEntries(
    fields.filter((key) => Object.hasOwn(record, key)).map((key) => [key, record[key]])
  );
}

/**
 * Keep only well-formed invoice records from the persisted JSON. The receipt
 * check trusts these fields. Reject the whole file if an entry is broken.
 */
function validInvoiceEntries(source) {
  return new Map(
    Object.entries(source || {}).filter(
      ([, r]) =>
        r &&
        typeof r === 'object' &&
        typeof r.invoice === 'string' &&
        typeof r.paymentHash === 'string' &&
        /^[0-9a-f]{64}$/.test(r.paymentHash) &&
        Number.isSafeInteger(r.amountSats) &&
        r.amountSats > 0 &&
        validBuyer(r.buyerPubkey) &&
        [
          'deliveryExpired',
          'deliveryPending',
          'cardDelivered',
          'chatDelivered',
          'receiptVerified',
          'expiryNotified',
        ].every((key) => r[key] === undefined || typeof r[key] === 'boolean') &&
        Number.isFinite(r.createdAt) &&
        (r.verifyUrl === undefined ||
          (typeof r.verifyUrl === 'string' && new URL(r.verifyUrl).protocol === 'https:')) &&
        (r.paidAt === undefined || Number.isFinite(r.paidAt))
    )
  );
}

export const DEFAULT_STORE_PATH =
  process.env.PROCESSED_STORE_PATH || join(__dirname, '..', 'data', '.processed.json');

export class ProcessedStore {
  /**
   * @param {string} [filePath] - Where to persist the JSON store.
   * @param {number} [maxAgeSeconds=0] - Prune entries older than this many
   *   seconds (0 = never prune). Should match the subscription lookback window.
   * @param {number} [invoiceMaxAgeSeconds] - Prune issued-invoice records older
   *   than this (0 = never).
   */
  constructor(
    filePath = DEFAULT_STORE_PATH,
    maxAgeSeconds = 0,
    invoiceMaxAgeSeconds = INVOICE_MAX_AGE_SECONDS
  ) {
    this.filePath = filePath;
    this.maxAgeSeconds = maxAgeSeconds;
    this.invoiceMaxAgeSeconds = invoiceMaxAgeSeconds;
    /**
     * orderId -> the invoice issued for it:
     * { invoice, paymentHash, amountSats, buyerPubkey, verifyUrl?, createdAt, paidAt? }
     * @type {Map<string, object>}
     */
    this.invoices = new Map();
    /** @type {Map<string, number>} id -> processedAt (unix seconds) */
    this.orders = new Map();
    /** @type {Map<string, number>} id -> processedAt (unix seconds) */
    this.receipts = new Map();
    this.failed = false;
    this.actions = new Map();
    this.wraps = new Map();
    this.load();
  }

  /** Load persisted IDs from disk and prune stale entries. */
  load() {
    let text;
    try {
      text = readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw Object.assign(new Error('Order store unreadable'), { code: error.code });
    }
    try {
      const data = JSON.parse(text);
      const object = (value) =>
        value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!object(data) || !['orders', 'receipts', 'invoices'].some((key) => object(data[key])))
        throw Error();
      for (const name of ['orders', 'receipts', 'invoices', 'actions', 'wraps']) {
        if (data[name] !== undefined && !object(data[name])) throw Error();
      }
      for (const name of ['orders', 'receipts', 'wraps']) {
        this[name] = new Map(Object.entries(data[name] || {}));
        for (const ts of this[name].values())
          if (!Number.isSafeInteger(ts) || ts < 0) throw Error();
      }
      this.invoices = validInvoiceEntries(data.invoices);
      if (Object.keys(data.invoices || {}).length !== this.invoices.size) throw Error();
      for (const [id, record] of this.invoices)
        this.invoices.set(id, selectFields(record, invoiceFields));
      this.actions = new Map(Object.entries(data.actions || {}));
      for (const [id, a] of this.actions) {
        if (
          !object(a) ||
          !['received', 'cancelled', 'confirmed', 'expired', 'interrupted'].includes(a.state) ||
          !validBuyer(a.buyerPubkey) ||
          (a.statusSent !== undefined && typeof a.statusSent !== 'boolean')
        )
          throw Error();
        const invoice = this.invoices.get(id);
        if (
          invoice &&
          (invoice.buyerPubkey !== a.buyerPubkey ||
            Boolean(invoice.paidAt) !== (a.state === 'confirmed'))
        )
          throw Error();
        if (!invoice && ['confirmed', 'expired'].includes(a.state)) throw Error();
        // A provider request may already have run but no invoice was made payable.
        // Cancel the interrupted order explicitly rather than issue a second invoice.
        if (a.state === 'received') a.state = 'interrupted';
        this.actions.set(id, selectFields(a, actionFields));
      }
      // Recover cancellations for delivery failures recorded by earlier builds.
      for (const [id, r] of this.invoices) {
        if (r.deliveryExpired && !r.paidAt && !r.expiryNotified && !this.actions.has(id)) {
          this.actions.set(id, { buyerPubkey: r.buyerPubkey, state: 'expired' });
        }
      }
      this.prune();
    } catch {
      throw Object.assign(new Error('Invalid order store'), { code: 'STORE_INVALID' });
    }
  }

  /** Drop entries older than the lookback window. */
  prune() {
    if (this.invoiceMaxAgeSeconds) {
      const invoiceCutoff = Math.floor(Date.now() / 1000) - this.invoiceMaxAgeSeconds;
      for (const [id, record] of this.invoices) {
        if (!this.actions.has(id) && !record.deliveryPending && record.createdAt < invoiceCutoff)
          this.invoices.delete(id);
      }
    }
    if (!this.maxAgeSeconds) {
      return;
    }
    const cutoff = Math.floor(Date.now() / 1000) - this.maxAgeSeconds;
    for (const [id, ts] of this.orders) {
      if (!this.actions.has(id) && ts < cutoff) this.orders.delete(id);
    }
    for (const [id, ts] of this.wraps) if (ts < cutoff) this.wraps.delete(id);
    for (const [id, ts] of this.receipts) {
      if (ts < cutoff) this.receipts.delete(id);
    }
  }

  /**
   * Persist the current state to disk. Writes to a sibling temp file then renames
   * it into place — rename is atomic on the same filesystem, so a crash mid-write
   * can't leave a truncated `.processed.json` (which would fail to parse on the
   * next `load()` and cause up to a lookback-window of gift wraps to be
   * re-processed, firing duplicate invoices/status updates). The store is small,
   * so a whole-file rewrite each time is fine.
   *
   * Throws on failure. No private data is logged.
   */
  save() {
    const tmpPath = `${this.filePath}.tmp`;
    try {
      const data = {
        orders: Object.fromEntries(this.orders),
        actions: Object.fromEntries(this.actions),
        wraps: Object.fromEntries(this.wraps),
        receipts: Object.fromEntries(this.receipts),
        invoices: Object.fromEntries(this.invoices),
      };
      // The data/ directory may not exist yet (fresh checkout, or an empty
      // just-created Docker volume) — create it before the first write.
      mkdirSync(dirname(this.filePath), { recursive: true });
      // A stale file from a previous UID may have broader permissions.
      rmSync(tmpPath, { force: true });
      writeFileSync(tmpPath, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmpPath, this.filePath);
      return true;
    } catch (error) {
      // Best-effort cleanup so a failed write doesn't leave a stray temp file.
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      this.failed = true;
      throw Object.assign(new Error('Order store write failed'), {
        code: error.code || 'STORE_WRITE',
      });
    }
  }

  // Records are replaced immutably. A failed atomic write restores all maps
  // so a later poll can retry without treating uncommitted work as complete.
  commit(change) {
    const maps = ['orders', 'receipts', 'actions', 'invoices', 'wraps'];
    const previous = Object.fromEntries(maps.map((key) => [key, new Map(this[key])]));
    try {
      change();
      this.prune();
      this.save();
    } catch (error) {
      Object.assign(this, previous);
      throw error;
    }
  }
  hasOrder(id) {
    return this.orders.has(id) || this.actions.has(id);
  }
  addOrder(id, buyerPubkey) {
    if (buyerPubkey !== undefined && !validBuyer(buyerPubkey)) throw Error('Invalid buyer');
    this.commit(() => {
      this.orders.set(id, Math.floor(Date.now() / 1000));
      if (buyerPubkey) this.actions.set(id, { buyerPubkey, state: 'received' });
    });
  }
  removeOrder(id) {
    this.commit(() => {
      this.orders.delete(id);
      this.actions.delete(id);
    });
  }
  hasReceipt(id) {
    return this.receipts.has(id);
  }
  addReceipt(id) {
    this.commit(() => this.receipts.set(id, Math.floor(Date.now() / 1000)));
  }
  rememberWraps(ids) {
    if (!ids.length) return;
    this.commit(() => {
      for (const id of ids) this.wraps.set(id, Math.floor(Date.now() / 1000));
      while (this.wraps.size > 10000) this.wraps.delete(this.wraps.keys().next().value);
    });
  }
  getInvoice(id) {
    return this.invoices.get(id);
  }
  addInvoice(id, { invoice, paymentHash, amountSats, buyerPubkey, verifyUrl, deliveryPending }) {
    if (this.invoices.has(id)) throw new Error('Order already has an invoice');
    const record = {
      invoice,
      paymentHash,
      amountSats,
      buyerPubkey,
      ...(deliveryPending ? { deliveryPending: true } : {}),
      ...(verifyUrl ? { verifyUrl } : {}),
      createdAt: Math.floor(Date.now() / 1000),
    };
    if (!validInvoiceEntries({ record }).size) throw new Error('Invalid invoice record');
    this.commit(() => {
      this.invoices.set(id, record);
      this.actions.delete(id);
    });
  }
  markCardDelivered(id) {
    this.recordDelivery(id, 'cardDelivered');
  }
  markChatDelivered(id) {
    this.recordDelivery(id, 'chatDelivered');
  }
  recordDelivery(id, field) {
    const record = this.invoices.get(id);
    if (!record?.deliveryPending || record.paidAt) return;
    const updated = { ...record, [field]: true };
    updated.deliveryPending = !(updated.cardDelivered && updated.chatDelivered);
    this.commit(() => this.invoices.set(id, updated));
  }
  markDelivered(id) {
    const record = this.invoices.get(id);
    if (record?.deliveryPending)
      this.commit(() => this.invoices.set(id, { ...record, deliveryPending: false }));
  }
  markDeliveryExpired(id) {
    const record = this.invoices.get(id);
    if (!record?.deliveryPending || record.paidAt) return;
    this.commit(() => {
      this.invoices.set(id, { ...record, deliveryPending: false, deliveryExpired: true });
      this.actions.set(id, { buyerPubkey: record.buyerPubkey, state: 'expired' });
    });
  }
  markCancelled(id, buyerPubkey) {
    if (!validBuyer(buyerPubkey)) throw Error('Invalid buyer');
    if (this.invoices.has(id)) throw Error('Cannot reject an invoiced order');
    this.commit(() => this.actions.set(id, { buyerPubkey, state: 'cancelled' }));
  }
  markReceiptVerified(id) {
    const record = this.invoices.get(id);
    if (record && !record.paidAt)
      this.commit(() => this.invoices.set(id, { ...record, receiptVerified: true }));
  }
  markPaid(id) {
    const record = this.invoices.get(id);
    if (!record || record.paidAt) return;
    this.commit(() => {
      this.invoices.set(id, {
        ...record,
        deliveryPending: false,
        paidAt: Math.floor(Date.now() / 1000),
      });
      this.actions.set(id, { buyerPubkey: record.buyerPubkey, state: 'confirmed' });
    });
  }
  markStatusSent(id, state) {
    const action = this.actions.get(id);
    if (action?.state === state)
      this.commit(() => this.actions.set(id, { ...action, statusSent: true }));
  }
  finishStatus(id, state) {
    if (this.actions.get(id)?.state === state)
      this.commit(() => {
        if (state === 'expired')
          this.invoices.set(id, { ...this.invoices.get(id), expiryNotified: true });
        this.actions.delete(id);
      });
  }
}
