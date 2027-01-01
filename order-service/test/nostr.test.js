/**
 * Tests for the order-service NIP-59 unwrap authentication and the polling
 * cursor monotonicity. Uses Node's built-in test runner (no extra deps):
 *   node --test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey, getPublicKey, finalizeEvent, nip44, nip59 } from 'nostr-tools';
import { NostrClient } from '../lib/nostr.js';

const now = () => Math.floor(Date.now() / 1000);

function testClient(sk) {
  const client = new NostrClient({
    nip44Decrypt: async (pk, content) => nip44.decrypt(content, nip44.getConversationKey(sk, pk)),
    ping: async () => {},
  }, []);
  client.pubkey = getPublicKey(sk);
  return client;
}

function encryptTo(senderSk, recipientPk, plaintext) {
  return nip44.encrypt(plaintext, nip44.getConversationKey(senderSk, recipientPk));
}

/**
 * Build a NIP-59 gift wrap (kind 1059) addressed to `merchantPk`.
 * @param {object} opts
 * @param {Uint8Array} opts.senderSk - signs the seal (the authenticated sender)
 * @param {string} opts.merchantPk - recipient
 * @param {string} [opts.rumorPubkey] - pubkey written into the inner rumor
 *   (defaults to the sender's pubkey; set differently to forge/spoof)
 * @param {boolean} [opts.tamperSealPubkey] - reassign the seal's `pubkey` to a
 *   different (forged) key after signing. Authentication then fails at step-2
 *   decrypt — the conversation key derived from the forged pubkey doesn't match,
 *   so nip44 decrypt throws — rather than via seal-signature verification.
 */
function buildGiftWrap({
  senderSk,
  merchantPk,
  rumorPubkey,
  tamperSealPubkey = false,
  unsignedSeal = false,
  tamperSealContent = false,
}) {
  const senderPk = getPublicKey(senderSk);
  const rumor = {
    kind: 16,
    pubkey: rumorPubkey ?? senderPk,
    content: 'test order',
    tags: [['p', merchantPk]],
    created_at: now(),
  };

  const sealTemplate = {
    kind: 13,
    content: encryptTo(senderSk, merchantPk, JSON.stringify(rumor)),
    tags: [],
    created_at: now(),
  };
  let seal = finalizeEvent(sealTemplate, senderSk);

  if (unsignedSeal) {
    // How this shop's website builds seals (DMProvider.tsx): no id/sig.
    seal = { ...sealTemplate, pubkey: senderPk };
  }

  if (tamperSealContent) {
    // Swap in different (validly encrypted) content after signing.
    const forgedRumor = { ...rumor, content: 'forged' };
    seal = { ...seal, content: encryptTo(senderSk, merchantPk, JSON.stringify(forgedRumor)) };
  }

  if (tamperSealPubkey) {
    // Reassign the seal's pubkey to a forged key. Caught by the seal signature
    // check (and, for unsigned seals, by the step-2 decrypt).
    const victimPk = getPublicKey(generateSecretKey());
    seal = { ...seal, pubkey: victimPk };
  }

  const ephemeralSk = generateSecretKey();
  const wrapTemplate = {
    kind: 1059,
    content: encryptTo(ephemeralSk, merchantPk, JSON.stringify(seal)),
    tags: [['p', merchantPk]],
    created_at: now(),
  };
  return finalizeEvent(wrapTemplate, ephemeralSk);
}

test('unwrapGiftWrap returns the rumor for a valid, authenticated gift wrap', async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const senderSk = generateSecretKey();
  const senderPk = getPublicKey(senderSk);

  const client = testClient(merchantSk);
  const wrap = buildGiftWrap({ senderSk, merchantPk });

  const rumor = await client.unwrapGiftWrap(wrap);
  assert.ok(rumor, 'expected a rumor');
  assert.equal(rumor.kind, 16);
  assert.equal(rumor.pubkey, senderPk, 'rumor pubkey is the authenticated sender');
  client.pool.close([]);
});

test('unwrapGiftWrap rejects a rumor whose pubkey != seal pubkey (spoofing)', async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const attackerSk = generateSecretKey();
  const victimPk = getPublicKey(generateSecretKey());

  const client = testClient(merchantSk);
  // Attacker signs the seal but forges the inner rumor's pubkey to the victim.
  const wrap = buildGiftWrap({ senderSk: attackerSk, merchantPk, rumorPubkey: victimPk });

  const rumor = await client.unwrapGiftWrap(wrap);
  assert.equal(rumor, null, 'spoofed rumor must be rejected');
  client.pool.close([]);
});

test('unwrapGiftWrap rejects a seal whose pubkey was reassigned', async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const senderSk = generateSecretKey();

  const client = testClient(merchantSk);
  const wrap = buildGiftWrap({ senderSk, merchantPk, tamperSealPubkey: true });

  const rumor = await client.unwrapGiftWrap(wrap);
  assert.equal(rumor, null, 'seal with a reassigned (forged) pubkey must be rejected');
  client.pool.close([]);
});

test("unwrapGiftWrap accepts an UNSIGNED seal (the shop website's format), authenticated by decrypt", async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const senderSk = generateSecretKey();

  const client = testClient(merchantSk);
  const rumor = await client.unwrapGiftWrap(buildGiftWrap({ senderSk, merchantPk, unsignedSeal: true }));
  assert.ok(rumor);
  assert.equal(rumor.pubkey, getPublicKey(senderSk));

  // ...but an unsigned seal with a forged pubkey still fails the decrypt.
  const forged = await client.unwrapGiftWrap(
    buildGiftWrap({ senderSk, merchantPk, unsignedSeal: true, tamperSealPubkey: true })
  );
  assert.equal(forged, null);
  client.pool.close([]);
});

test('unwrapGiftWrap rejects a SIGNED seal whose signature does not verify', async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const senderSk = generateSecretKey();

  const client = testClient(merchantSk);
  const wrap = buildGiftWrap({ senderSk, merchantPk, tamperSealContent: true });
  assert.equal(await client.unwrapGiftWrap(wrap), null);
  client.pool.close([]);
});

test('unwrapGiftWrap rejects a gift wrap whose own signature does not verify', async () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const senderSk = generateSecretKey();

  const client = testClient(merchantSk);
  const wrap = buildGiftWrap({ senderSk, merchantPk });
  assert.equal(await client.unwrapGiftWrap({ ...wrap, created_at: wrap.created_at + 1 }), null);
  assert.equal(await client.unwrapGiftWrap({ ...wrap, sig: undefined }), null);
  client.pool.close([]);
});

test('subscribe keeps the since cursor monotonic (never moves backwards)', async () => {
  const merchantSk = generateSecretKey();
  const client = testClient(merchantSk);

  const sinceCalls = [];
  // Fake pool: always returns an event with an OLD created_at (mimicking a
  // NIP-59 randomized past timestamp) and records the `since` it was queried with.
  client.pool = {
    querySync: async (_relays, filter) => {
      sinceCalls.push(filter.since);
      return [{ id: `e${sinceCalls.length}`, created_at: 500 }];
    },
    close: () => {},
  };
  client.relays = ['wss://example'];

  const startSince = 100000;
  const lookback = 100;
  const unsub = client.subscribe({ since: startSince }, async () => {}, 10, lookback);

  // Let a few poll cycles run.
  await new Promise((r) => setTimeout(r, 60));
  unsub();

  assert.ok(sinceCalls.length >= 2, 'expected multiple polls');
  for (const since of sinceCalls) {
    assert.ok(since >= startSince, `since cursor moved backwards: ${since} < ${startSince}`);
  }
});

test('unwrap failure logs a fixed reason without the malformed private contents', async (t) => {
  const merchantSk = generateSecretKey();
  const senderSk = generateSecretKey();
  const client = testClient(merchantSk);
  const wrap = finalizeEvent({
    kind: 1059, created_at: now(), tags: [['p', getPublicKey(merchantSk)]],
    content: encryptTo(senderSk, getPublicKey(merchantSk), 'private-contact@example.invalid'),
  }, senderSk);
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  assert.equal(await client.unwrapGiftWrap(wrap), null);
  assert.deepEqual(warnings, [['[Nostr] Failed to unwrap gift wrap']]);
});

test('requires buyer delivery and treats sender-copy failure as non-fatal', async (t) => {
  const merchantKey = generateSecretKey();
  const buyerKey = generateSecretKey();
  const buyer = getPublicKey(buyerKey);
  const client = testClient(merchantKey);
  client.signer.nip44Encrypt = async (recipient, text) => encryptTo(merchantKey, recipient, text);
  client.signer.signEvent = async (template) => finalizeEvent(template, merchantKey);
  client.relays = ['wss://example.invalid'];
  client.inbox = async () => [];
  const rumor = { kind: 14, tags: [['p', buyer]], content: 'Test invoice' };
  const published = [];
  const sentAt = Date.now();
  t.mock.method(Date, 'now', () => sentAt + published.length * 2000);
  client.pool.publish = (_urls, event) => {
    published.push(event);
    return published.length === 1 ? [Promise.resolve('ok')] : [Promise.reject(Error('offline'))];
  };
  await client.sendGiftWrap(buyer, rumor);
  assert.equal(published.length, 2);
  assert.deepEqual(published[1].tags, [['p', client.pubkey]]);
  const message = nip59.unwrapEvent(published[0], buyerKey);
  assert.deepEqual(message.tags, [['p', buyer]]);
  assert.deepEqual(nip59.unwrapEvent(published[1], merchantKey), message);
  await assert.rejects(client.sendGiftWrap(buyer, rumor));
  assert.equal(published.length, 4);
  assert.equal(published[2].id, published[3].id);
  assert.equal(await client.unwrapGiftWrap(published[1]), null);
});
