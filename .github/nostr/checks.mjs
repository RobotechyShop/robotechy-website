import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey, getPublicKey, finalizeEvent, getEventHash } from 'nostr-tools/pure';
import { buildNote, shop, publish, signAndDeliver, pairForNotes } from './note.mjs';

const web = 'RobotechyShop/robotechy-website';
const app = 'RobotechyShop/robotechy-app';
const tag = 'v1.2.3';
const release = {
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: '2026-11-03T09:15:00Z',
  body: '## Release\n- **Project history** (#33)\n- Contact person@example.org\n<!-- hidden -->',
};
const note = buildNote(web, tag, release);
test('stable shop note with public highlights and repeatable ID', () => {
  assert.equal(note.kind, 1);
  assert.equal(note.pubkey, shop);
  assert.match(note.content, /Robotechy website v1.2.3/);
  assert.match(note.content, /• Project history\n/);
  assert.match(note.content, /releases\/tag\/v1.2.3/);
  assert.doesNotMatch(note.content, /hidden|Contact|#33/);
  assert.equal(getEventHash(note), getEventHash(buildNote(web, tag, release)));
});
test('private app summaries are opt in and omit the private URL', () => {
  const normal = buildNote(app, tag, release);
  assert.doesNotMatch(normal.content, /history|github/);
  const approved = buildNote(app, tag, {
    ...release,
    body:
      release.body + '\n<!-- public-nostr -->\n- New designs\n<!-- end-public-nostr -->\n- private',
  });
  assert.match(approved.content, /Robotechy app v1.2.3/);
  assert.match(approved.content, /New designs/);
  assert.doesNotMatch(approved.content, /private|history|github/);
});
test('reject unpublished, prerelease, wrong repo and mismatched tags', () => {
  for (const item of [
    { prerelease: true },
    { draft: true },
    { tag_name: 'v5.0.1' },
    { published_at: null },
  ])
    assert.throws(() => buildNote(web, tag, { ...release, ...item }));
  assert.throws(() => buildNote('other', tag, release));
  assert.throws(() => buildNote(web, 'v1.2.3-rc', { ...release, tag_name: 'v1.2.3-rc' }));
});
const key = generateSecretKey();
const fixture = { ...note, pubkey: getPublicKey(key) };
const signer = {
  connect: async () => {},
  getPublicKey: async () => fixture.pubkey,
  signEvent: async (ev) => finalizeEvent(structuredClone(ev), key),
};
test('refuse wrong identity or event kind before publishing', async () => {
  await assert.rejects(publish(note, signer, {}), /Wrong shop/);
  for (const event of [fixture, { ...note, kind: 14 }])
    await assert.rejects(publish(event, signer, {}), /Unexpected note/);
});
test('refuse altered content even with a valid signature', async () => {
  await assert.rejects(
    signAndDeliver(
      fixture,
      { ...signer, signEvent: (ev) => signer.signEvent({ ...ev, content: 'changed' }) },
      {}
    ),
    /changed/
  );
});
test('require at least two positive relay acknowledgements', async () => {
  function pool(remaining) {
    return {
      ensureRelay: async () => ({
        publish: async () => {
          if (remaining-- <= 0) throw Error();
        },
      }),
    };
  }
  await assert.rejects(signAndDeliver(fixture, signer, pool(1)), /Insufficient/);
  assert.match(await signAndDeliver(fixture, signer, pool(2)), /^https:\/\/njump.me\/nevent1/);
});

test('pair once for public notes only, reject refused connections', async () => {
  const calls = [];
  const client = {
    sendRequest: async (...args) => {
      calls.push(args);
      return 'ack';
    },
  };
  const pointer = { pubkey: 'test', secret: 'fixture' };
  await pairForNotes(client, pointer, app);
  await pairForNotes(client, { pubkey: 'test' }, app);
  assert.deepEqual(calls, [
    [
      'connect',
      ['test', 'fixture', 'get_public_key,sign_event:1', JSON.stringify({ name: 'Robotechy app releases' })],
    ],
  ]);
  await assert.rejects(pairForNotes({ sendRequest: async () => 'no' }, pointer, web), /declined/);
});
