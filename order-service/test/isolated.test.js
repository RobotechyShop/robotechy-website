import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey, getPublicKey, finalizeEvent, nip19, nip44, nip59 } from 'nostr-tools';
import {
  connectShopSigner,
  deadline,
  loadShopSigner,
  ORDER_PERMISSIONS,
} from '../lib/shopSigner.js';
import { NostrClient } from '../lib/nostr.js';
import { generateInvoice } from '../lib/lightning.js';
import { availability } from '../../public-status.mjs';

const shop = generateSecretKey();
const pk = getPublicKey(shop);
const customer = generateSecretKey();
const customerPk = getPublicKey(customer);
const remote = getPublicKey(generateSecretKey());
const config = {
  npub: nip19.npubEncode(pk),
  clientKey: Buffer.from(generateSecretKey()).toString('hex'),
  bunker: 'bunker://' + remote + '?relay=wss%3A%2F%2Frelay.example',
};
const signer = {
  getPublicKey: async () => pk,
  close: async () => {},
  signEvent: async (template) => finalizeEvent(template, shop),
  nip44Encrypt: async (user, text) => nip44.encrypt(text, nip44.getConversationKey(shop, user)),
  nip44Decrypt: async (user, text) => nip44.decrypt(text, nip44.getConversationKey(shop, user)),
};

test('pair with restricted methods and pin shop account separately from signer identity', async () => {
  const calls = [];
  const create = () => ({
    ...signer,
    sendRequest: async (...args) => {
      calls.push(args);
      return 'ack';
    },
  });
  await connectShopSigner({ ...config, create, bunker: config.bunker + '&secret=fixture' });
  assert.equal(calls[0][0], 'connect');
  assert.deepEqual(calls[0][1].slice(0, 3), [remote, 'fixture', ORDER_PERMISSIONS]);
  assert.deepEqual(ORDER_PERMISSIONS.split(','), [
    'nip44_encrypt',
    'nip44_decrypt',
    'sign_event:13',
  ]);
  await connectShopSigner({ ...config, create });
  assert.equal(calls.length, 1);
  await assert.rejects(
    connectShopSigner({ ...config, create, npub: nip19.npubEncode(customerPk) }),
    /mismatch/
  );
  await assert.rejects(
    connectShopSigner({ ...config, create, clientKey: Buffer.from(shop).toString('hex') })
  );
  await assert.rejects(
    connectShopSigner({ ...config, create, bunker: config.bunker.replace('wss', 'ws') })
  );
  assert.throws(() => loadShopSigner({ MERCHANT_NSEC: 'forbidden' }), /Local merchant/);
  await assert.rejects(deadline(new Promise(() => {}), 10), /timeout/);
});

test('remote-sign order round trip, sender copy, ACK and tampered reply rejection', async () => {
  const client = new NostrClient(signer, ['wss://relay.example']);
  client.pool.querySync = async () => [];
  await client.init();
  const tags = [
    ['p', pk],
    ['type', '1'],
  ];
  const incoming = nip59.wrapEvent({ kind: 16, tags, content: 'private' }, customer, pk);
  assert.equal((await client.unwrapGiftWrap(incoming)).pubkey, customerPk);
  const sent = [];
  client.pool.publish = (_, event) => {
    sent.push(event);
    return [Promise.resolve('ok')];
  };
  const reply = {
    kind: 16,
    tags: [
      ['p', customerPk],
      ['type', '2'],
    ],
    content: 'private invoice',
  };
  await client.sendGiftWrap(customerPk, reply);
  assert.equal(sent.length, 2);
  const buyer = nip59.unwrapEvent(sent[0], customer);
  assert.equal(buyer.pubkey, pk);
  assert.equal(buyer.content, reply.content);
  assert.deepEqual(nip59.unwrapEvent(sent[1], shop), buyer);
  assert.equal(await client.unwrapGiftWrap(sent[1]), null);
  assert.equal(await client.unwrapGiftWrap(sent[0]), null);
  assert.deepEqual(sent[0].tags, [['p', customerPk]]);
  client.pool.publish = () => [Promise.reject(new Error('offline'))];
  await assert.rejects(client.sendGiftWrap(customerPk, reply));
  client.signer = { ...signer, signEvent: async (template) => finalizeEvent(template, customer) };
  await assert.rejects(client.wrapFor(customerPk, reply), /Unexpected shop/);
});

test('skip project and expired wraps before contacting the signer', async () => {
  let calls = 0;
  const client = await new NostrClient(
    {
      ...signer,
      nip44Decrypt: () => {
        calls++;
      },
    },
    []
  ).init();
  for (const tag of [
    ['k', '30078'],
    ['expiration', '1'],
  ]) {
    const event = finalizeEvent(
      { kind: 1059, content: 'private', tags: [['p', pk], tag], created_at: 1 },
      customer
    );
    assert.equal(await client.unwrapGiftWrap(event), null);
  }
  assert.equal(calls, 0);
});

test('the provider receives only the amount, even when accepting comments', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url));
    return Response.json(
      calls.length === 1
        ? { callback: 'https://example.org/invoice', commentAllowed: 200 }
        : { pr: 'lnbc-fixture' }
    );
  });
  await generateInvoice('merchant@example.org', 123, 'never-leave-the-shop');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].search, '?amount=123000');
});

test('website fails closed when processor heartbeat is absent, stale or malformed', () => {
  const ok = JSON.stringify({
    lightning: 'ok',
    checkedAt: new Date(1000).toISOString(),
    buyer: 'secret',
  });
  assert.equal(availability(ok, 2000), 'ok');
  assert.equal(availability(ok, 152000), 'unavailable');
  for (const raw of [undefined, 'bad', '{}', '{"lightning":"ok"}']) {
    assert.equal(availability(raw), 'unavailable');
  }
});

test('real NIP-46 client exchanges encrypted RPCs with a simulated signer', async () => {
  const { BunkerSigner } = await import('nostr-tools/nip46');
  const { verifyEvent } = await import('nostr-tools');
  const remoteSk = generateSecretKey();
  const remotePk = getPublicKey(remoteSk);
  const methods = [];
  let receive;
  const pool = {
    subscribe(relays, filter, callbacks) {
      assert.deepEqual(filter.authors, [remotePk]);
      receive = callbacks.onevent;
      return { close() {} };
    },
    publish(relays, event) {
      return [
        (async () => {
          assert.equal(event.kind, 24133);
          assert.ok(verifyEvent(event));
          assert.deepEqual(event.tags, [['p', remotePk]]);
          const key = nip44.getConversationKey(remoteSk, event.pubkey);
          const { id, method, params } = JSON.parse(nip44.decrypt(event.content, key));
          methods.push(method);
          const handlers = {
            connect: () => 'ack',
            ping: () => 'pong',
            get_public_key: () => pk,
            nip44_encrypt: () => signer.nip44Encrypt(...params),
            nip44_decrypt: () => signer.nip44Decrypt(...params),
            sign_event: async () => JSON.stringify(await signer.signEvent(JSON.parse(params[0]))),
          };
          const result = await handlers[method]();
          await receive(
            finalizeEvent(
              {
                kind: 24133,
                created_at: Math.floor(Date.now() / 1000),
                content: nip44.encrypt(JSON.stringify({ id, result }), key),
                tags: [['p', event.pubkey]],
              },
              remoteSk
            )
          );
        })(),
      ];
    },
  };
  const bunker = await connectShopSigner({
    ...config,
    bunker: config.bunker.replace(remote, remotePk) + '&secret=fixture',
    create: (key, pointer) => BunkerSigner.fromBunker(key, pointer, { pool }),
  });
  await bunker.ping();
  const client = await new NostrClient(bunker, []).init();
  const event = nip59.wrapEvent({ kind: 16, tags: [['p', pk]], content: 'order' }, customer, pk);
  assert.equal((await client.unwrapGiftWrap(event)).content, 'order');
  const reply = await client.wrapFor(customerPk, {
    kind: 16,
    tags: [['p', customerPk]],
    content: 'invoice',
  });
  assert.equal(nip59.unwrapEvent(reply, customer).content, 'invoice');
  assert.deepEqual(methods, [
    'connect',
    'get_public_key',
    'ping',
    'nip44_decrypt',
    'nip44_decrypt',
    'nip44_encrypt',
    'sign_event',
  ]);
  await bunker.close();
});

test('honour buyer inbox preferences without connecting to private network addresses', async () => {
  const { listedRelays, publicLookup, PublicRelaySocket } = await import('../lib/publicRelay.js');
  const events = [
    {
      kind: 10002,
      pubkey: pk,
      tags: [
        ['r', 'wss://write.example', 'write'],
        ['r', 'wss://read.example'],
      ],
    },
    {
      kind: 10050,
      pubkey: pk,
      tags: [
        ['relay', 'ws://invalid'],
        ['relay', 'wss://127.0.0.1'],
        ['relay', 'wss://inbox.example'],
        ['relay', 'wss://[::1]'],
      ],
    },
  ];
  assert.deepEqual(listedRelays(events, pk), ['wss://inbox.example']);
  assert.deepEqual(listedRelays(events.slice(0, 1), pk), ['wss://read.example']);
  assert.throws(() => new PublicRelaySocket('wss://127.1'), /Invalid relay/);
  const resolve = (addresses) =>
    new Promise((res, rej) =>
      publicLookup(
        'relay.example',
        { all: true },
        (err, usable) => (err ? rej(err) : res(usable)),
        (_host, _options, callback) =>
          callback(
            null,
            addresses.map((address) => ({ address }))
          )
      )
    );
  await assert.rejects(
    resolve(['::1', '127.0.0.1', '192.168.1.1', '::ffff:127.0.0.1', '169.254.169.254'])
  );
  assert.deepEqual(await resolve(['10.1.1.1', '1.1.1.1']), [{ address: '1.1.1.1' }]);
});

test('timed out decryptions stay retryable even if the next ping succeeds', async () => {
  const { SignerTimeout } = await import('../lib/shopSigner.js');
  const client = await new NostrClient(
    {
      ...signer,
      ping: async () => {},
      nip44Decrypt: async () => {
        throw new SignerTimeout();
      },
    },
    []
  ).init();
  const event = nip59.wrapEvent({ kind: 16, tags: [['p', pk]], content: 'order' }, customer, pk);
  await assert.rejects(client.unwrapGiftWrap(event), SignerTimeout);
});
