/**
 * Nostr client for publishing events and subscribing to orders
 */

import { SimplePool, getEventHash, nip59 } from 'nostr-tools';
import { randomInt, randomUUID } from 'node:crypto';
import { listedRelays, PublicRelaySocket } from './publicRelay.js';
import { deadline, SignerTimeout } from './shopSigner.js';
import WebSocket from 'ws';
import { isSignedEvent } from './eventArchive.js';

// Set WebSocket for nostr-tools in Node.js environment
globalThis.WebSocket = WebSocket;

class DecryptUnavailable extends Error {}
class InvalidCiphertext extends Error {}

// Only classify explicit payload errors. A generic refusal, lost connection
// or timeout must never become a permanent acknowledgement.
const PAYLOAD_ERROR =
  /^(?:invalid (?:payload length|data length|base64|padding|MAC|ciphertext)|unknown encryption version|payload must be a valid string|bad MAC|MAC verification failed)\b/i;

export class NostrClient {
  constructor(signer, fallbackRelays) {
    this.signer = signer;
    this.fallbackRelays = fallbackRelays;
    this.pool = new SimplePool({ websocketImplementation: PublicRelaySocket });
    this.relays = [];
    this.pubkey = '';
  }

  /**
   * Pin the shop account and discover its public inbox.
   */
  async init() {
    this.pubkey = await deadline(this.signer.getPublicKey());
    if (!this.fallbackRelays.length) return this;
    this.relays = [...new Set([...this.fallbackRelays, ...(await this.inbox(this.pubkey))])];
    return this;
  }

  async inbox(pubkey) {
    try {
      const events = await this.pool.querySync(
        this.fallbackRelays,
        { kinds: [10050, 10002], authors: [pubkey], limit: 8 },
        { maxWait: 2500 }
      );
      return listedRelays(events, pubkey);
    } catch {
      return [];
    }
  }

  /**
   * Unwrap a NIP-17 gift wrap (kind 1059) addressed to the merchant.
   *
   * Performs the standard NIP-59 double-decrypt:
   *   1. nip44-decrypt the gift wrap content (encrypted to the merchant by the
   *      wrap's ephemeral pubkey) -> kind 13 seal.
   *   2. nip44-decrypt the seal content (encrypted to the merchant by the real
   *      sender) -> inner rumor (kind 14/16/17).
   *
   * Signatures: the gift wrap's (ephemeral-key) signature must verify. A seal
   * that carries a signature must verify too (NIP-59 seals from standard
   * clients, and this service's own, are signed). An UNSIGNED seal is still
   * accepted, because this shop's website deliberately sends unsigned seals
   * (src/components/DMProvider.tsx), so requiring one would reject every order.
   * For those, the sender is authenticated by the step-2 decrypt (NIP-44 is
   * keyed to ECDH(merchant, seal.pubkey) and MAC'd, so only the real sender —
   * or the merchant — can produce it) plus a `seal.pubkey === rumor.pubkey`
   * binding. The returned rumor is an UNSIGNED inner event with no `id`/`sig`.
   *
   * @param {import('nostr-tools').Event} giftWrapEvent - kind 1059 event
   * @returns {Omit<import('nostr-tools').Event, 'id'|'sig'> | null} the unsigned
   *   inner rumor (no id/sig), or null if invalid
   */
  async unwrapGiftWrap(giftWrapEvent) {
    try {
      if (
        giftWrapEvent.kind !== 1059 ||
        !giftWrapEvent.tags?.some(([t, v]) => t === 'p' && v === this.pubkey) ||
        giftWrapEvent.tags.some(
          ([t, v]) =>
            (t === 'k' && v === '30078') || (t === 'expiration' && Number(v) <= Date.now() / 1000)
        )
      ) {
        return null;
      }

      // The relay pool verifies signatures on receipt; re-check here so this
      // method is safe for any caller (and a tampered copy can't slip through).
      if (!isSignedEvent(giftWrapEvent)) {
        console.warn('[Nostr] Invalid gift wrap signature');
        return null;
      }

      // Step 1: decrypt the wrap with the ephemeral pubkey -> seal (kind 13)
      const sealJson = await this.decryptEnvelope(giftWrapEvent.pubkey, giftWrapEvent.content);
      const seal = JSON.parse(sealJson);

      if (seal.kind !== 13) {
        console.warn('[Nostr] Invalid seal kind');
        return null;
      }

      if (typeof seal.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(seal.pubkey)) {
        console.warn('[Nostr] Invalid seal pubkey');
        return null;
      }

      // A SIGNED seal must verify. Unsigned seals are tolerated only because
      // this shop's website sends them (see the method comment): for those,
      // authentication comes from the step-2 decrypt plus the pubkey binding.
      if (seal.sig !== undefined && !isSignedEvent(seal)) {
        console.warn('[Nostr] Seal signature does not verify');
        return null;
      }

      // A signed shop copy cannot be an incoming buyer order.
      if (
        seal.pubkey === this.pubkey ||
        seal.tags?.some(([t, v]) => t === 'expiration' && Number(v) <= Date.now() / 1000)
      )
        return null;

      // Step 2: decrypt the seal with the real sender's pubkey -> inner rumor
      const rumorJson = await this.decryptEnvelope(seal.pubkey, seal.content);
      const rumor = JSON.parse(rumorJson);

      // Bind the rumor to the seal: the rumor's claimed author must be the seal's
      // (authenticated) sender, or the sender was forged.
      if (
        seal.pubkey !== rumor.pubkey ||
        !rumor.tags?.some((t) => Array.isArray(t) && t[0] === 'p' && t[1] === this.pubkey)
      ) {
        console.warn('[Nostr] Sender not authenticated (seal/rumor pubkey mismatch)');
        return null;
      }

      return rumor;
    } catch (error) {
      if (error instanceof SignerTimeout || error instanceof DecryptUnavailable) throw error;
      console.warn('[Nostr] Failed to unwrap gift wrap');
      return null;
    }
  }

  async decryptEnvelope(pubkey, ciphertext) {
    try {
      return await this.decrypt(pubkey, ciphertext);
    } catch (error) {
      if (!(error instanceof InvalidCiphertext)) throw error;
      // Share a single fresh permission check across a batch of bad wraps.
      // Never use a previous heartbeat to certify an unrelated rejection.
      if (!this.probe) {
        this.probe = deadline(this.checkSigner(), 15000)
          .then(
            () => true,
            () => false
          )
          .finally(() => {
            setTimeout(() => {
              this.probe = undefined;
            }, 3000).unref();
          });
      }
      if (!(await this.probe)) throw new DecryptUnavailable();
      throw error; // The outer unwrap drops invalid data after a healthy probe.
    }
  }

  async decrypt(pubkey, ciphertext) {
    try {
      const text = await deadline(this.signer.nip44Decrypt(pubkey, ciphertext), 10000);
      if (typeof text !== 'string' || !text.length) throw new DecryptUnavailable();
      return text;
    } catch (error) {
      if (error instanceof SignerTimeout) throw error;
      if (PAYLOAD_ERROR.test(typeof error === 'string' ? error : (error?.message ?? '')))
        throw new InvalidCiphertext();
      throw new DecryptUnavailable('Remote decryption unavailable');
    }
  }

  // Exercise all three delegated permissions locally. Publish nothing.
  async checkSigner() {
    const challenge = randomUUID();
    const encrypted = await deadline(this.signer.nip44Encrypt(this.pubkey, challenge), 5000);
    if ((await this.decrypt(this.pubkey, encrypted)) !== challenge)
      throw new DecryptUnavailable('Signer self-test failed');
    await this.signSeal(encrypted);
  }

  async wrapFor(recipient, rumor) {
    if (![14, 16, 17].includes(rumor.kind)) throw new Error('Unsupported shop reply');
    const now = Math.floor(Date.now() / 1000);
    const inner = {
      kind: rumor.kind,
      tags: rumor.tags,
      content: rumor.content,
      created_at: rumor.created_at ?? now,
      pubkey: this.pubkey,
    };
    inner.id = getEventHash(inner);
    const content = await deadline(this.signer.nip44Encrypt(recipient, JSON.stringify(inner)));
    return nip59.createWrap(await this.signSeal(content), recipient);
  }

  async signSeal(content) {
    const now = Math.floor(Date.now() / 1000);
    const template = { kind: 13, tags: [], content, created_at: now - randomInt(172800) };
    const expected = getEventHash({ ...template, pubkey: this.pubkey });
    const seal = await deadline(this.signer.signEvent(template));
    if (seal.id !== expected || !isSignedEvent(seal) || getEventHash(seal) !== expected) {
      throw new Error('Unexpected shop signature');
    }
    return seal;
  }

  /**
   * Send a NIP-17 gift-wrapped message to a recipient.
   *
   * Wraps an arbitrary inner rumor (kind 14/16/17) following NIP-59: the rumor is
   * authored by the merchant (unsigned), sealed in a kind 13 (signed by the
   * merchant), and wrapped in a kind 1059 (signed by a fresh ephemeral key with a
   * randomized past timestamp). Published to the merchant + recipient relay union.
   *
   * @param {string} recipientPubkey
   * @param {{kind: number, content: string, tags: string[][], created_at?: number}} rumor
   * @returns {Promise<import('nostr-tools').Event>} the published gift wrap
   */
  async sendGiftWrap(recipientPubkey, rumor) {
    // Both recipients must see the same message ID even after a slow relay ACK.
    rumor = { ...rumor, created_at: rumor.created_at ?? Math.floor(Date.now() / 1000) };
    const giftWrap = await this.wrapFor(recipientPubkey, rumor);

    const targetRelays = [...new Set([...this.relays, ...(await this.inbox(recipientPubkey))])];

    console.log(`[Nostr] Sending gift wrap via ${targetRelays.length} relays`);

    // SimplePool.publish returns an array of promises. Wait for a relay ACK
    // before treating delivery to the buyer as successful.
    const publish = () => Promise.any(this.pool.publish(targetRelays, giftWrap, { maxWait: 8000 }));
    try {
      await publish();
    } catch {
      // A lost ACK is ambiguous. Retry the exact encrypted event once, so
      // relays and recipients deduplicate it without creating a new invoice.
      await publish();
    }

    // Keep the original buyer p tag inside the encrypted sender copy so the
    // shop can reconstruct the conversation and order status on another device.
    // Failure to save a copy must never cause a second invoice to be issued.
    if (recipientPubkey !== this.pubkey) {
      try {
        const copy = await this.wrapFor(this.pubkey, rumor);
        await Promise.any(this.pool.publish(this.relays, copy, { maxWait: 5000 }));
      } catch {
        console.warn('[Nostr] Buyer delivery succeeded but the shop copy was not confirmed');
      }
    }
    return giftWrap;
  }

  /**
   * Subscribe to events with a filter using polling
   * (Many relays have issues with subscribeMany, so we poll instead)
   * @param {import('nostr-tools').Filter} filter - Single filter object
   * @param {(event: import('nostr-tools').Event) => void} onEvent
   * @param {number} [intervalMs=5000] - Polling interval
   * @param {number} [sinceLookbackSeconds=0] - When advancing the `since` cursor,
   *   keep this many seconds of lookback. Required for NIP-17 gift wraps, whose
   *   `created_at` is randomized up to 2 days in the past (NIP-59), so a fresh
   *   wrap can carry a timestamp older than the newest one already seen.
   * @returns {(() => Promise<void>) & {retryDeferred: () => void}} - Polling controls
   */
  subscribe(filter, onEvent, intervalMs = 5000, sinceLookbackSeconds = 0, store) {
    const batch = new InboxBatch(store);
    let running = true,
      timer,
      active;
    let since = filter.since || Math.floor(Date.now() / 1000);
    const poll = async () => {
      try {
        // Dedup entries age out even if the inbox is quiet. Never re-open
        // older wraps after their order or cancellation record has expired.
        const pollTime = Math.floor(Date.now() / 1000);
        if (sinceLookbackSeconds > 0) since = Math.max(since, pollTime - sinceLookbackSeconds);
        const events = await this.pool.querySync(
          this.relays,
          { ...filter, since },
          { maxWait: 8000 }
        );
        if (!running) return;
        const eligible =
          sinceLookbackSeconds > 0
            ? events.filter(
                (e) =>
                  Number.isSafeInteger(e.created_at) &&
                  e.created_at >= since &&
                  e.created_at <= pollTime
              )
            : events;
        await batch.run(eligible, onEvent, () => running);
        const now = Math.floor(Date.now() / 1000);
        for (const event of eligible) {
          if (Number.isSafeInteger(event.created_at))
            since = Math.max(since, Math.min(now, event.created_at) - sinceLookbackSeconds);
        }
      } catch {
        console.warn('[Nostr] Relay poll incomplete');
      }
      if (running)
        timer = setTimeout(() => {
          active = poll();
        }, intervalMs);
    };
    active = poll();
    const unsubscribe = () => {
      running = false;
      clearTimeout(timer);
      return active;
    };
    // Only a failed-to-healthy heartbeat transition lifts the backoff.
    unsubscribe.retryDeferred = () => batch.failures.clear();
    return unsubscribe;
  }

  /**
   * Close all connections
   */
  close() {
    console.log('[Nostr] Closing all connections');
    this.pool.destroy();
    return this.signer.close();
  }
}

// A stalled signer RPC must not block later envelopes or poison the next poll.
// Retry separately, then quarantine briefly. Outages never mark a wrap invalid.
export class InboxBatch {
  constructor(store) {
    this.store = store;
    this.seen = new Set();
    this.failures = new Map();
  }
  async run(events, handle, running = () => true, now = Date.now()) {
    const distinct = new Map();
    for (const event of events) {
      if (
        this.store?.wraps.has(event.id) ||
        this.seen.has(event.id) ||
        (this.failures.get(event.id)?.until ?? 0) > now
      )
        continue;
      distinct.set(event.id, event);
    }
    const queue = [...distinct.values()]
      .sort((a, b) => Number(this.failures.has(a.id)) - Number(this.failures.has(b.id)))
      .slice(0, 32);
    const complete = [];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (running() && queue.length) {
          const event = queue.shift();
          try {
            // A handler can request a later retry without acknowledging the wrap.
            if ((await handle(event)) === false) {
              this.failures.set(event.id, { count: 0, until: now + 60000 });
              continue;
            }
            this.failures.delete(event.id);
            complete.push(event.id);
          } catch (error) {
            const count = (this.failures.get(event.id)?.count ?? 0) + 1;
            const delay = count < 3 ? 0 : Math.min(6 * 3600000, 300000 * 2 ** (count - 3));
            this.failures.set(event.id, { count, until: now + delay });
            console.warn(
              count >= 3
                ? '[Nostr] Envelope quarantined temporarily'
                : error instanceof SignerTimeout
                  ? '[Nostr] Signer timeout, envelope deferred'
                  : '[Nostr] Envelope processing deferred'
            );
          }
        }
      })
    );
    while (this.failures.size > 2048) this.failures.delete(this.failures.keys().next().value);
    if (this.store) this.store.rememberWraps(complete);
    else {
      for (const id of complete) this.seen.add(id);
      while (this.seen.size > 10000) this.seen.delete(this.seen.values().next().value);
    }
  }
}
