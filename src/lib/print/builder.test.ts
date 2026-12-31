// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NPool } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, nip19, nip59, verifyEvent } from 'nostr-tools';
import { defaultFilament } from './estimate';
import { cleanSTL, parseSTL, rotate } from './model';
import { prepareRequest } from './request';
import { fetchModel } from './attachment';

vi.mock('./readModel', () => ({
  readModel: async (file: File) => parseSTL(await file.arrayBuffer()),
}));

function identity() {
  const key = generateSecretKey();
  return { key, pubkey: getPublicKey(key), signer: new NSecSigner(key) };
}

const isaac = identity(),
  alice = identity();
const positions = new Float32Array([
  0, 0, 0, 0, 20, 0, 10, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 30, 0, 0, 0, 0, 0, 30, 0, 20, 0, 10, 0, 0,
  0, 20, 0, 0, 0, 30,
]);
const model = rotate(
  parseSTL(cleanSTL({ positions, dimensions: [10, 20, 30], volume: 1000, area: 600 })),
  0
);
const project = {
  id: 'gear',
  name: 'Private gear',
  filename: 'gear.stl',
  filament: defaultFilament,
  infill: 30,
  notes: 'Check tolerance',
  model,
};

const envelopes: NostrEvent[] = [];
let encrypted: ArrayBuffer;
const publish = vi.fn(async (event: NostrEvent) => {
  envelopes.push(event);
});
const pool = { query: async () => [], event: publish } as unknown as NPool;
const upload = vi.fn(async (file: File) => {
  encrypted = await file.arrayBuffer();
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', encrypted)).toString('hex');
  return [['url', 'https://blossom.primal.net/' + digest]];
});

beforeEach(() => {
  vi.stubEnv('VITE_MERCHANT_NPUB', nip19.npubEncode(isaac.pubkey));
  vi.clearAllMocks();
  envelopes.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('print builder', () => {
  it('retries only the missing guest attachment, keeping the original guest identity', async () => {
    const details = { ...project, email: 'guest@example.com' };
    const send = await prepareRequest(pool, details, upload);
    publish
      .mockImplementationOnce(async (w) => {
        envelopes.push(w);
      })
      .mockRejectedValueOnce(new Error('Offline'));
    await expect(send()).rejects.toThrow();
    await send();
    expect(envelopes).toHaveLength(2);
    const sender = nip59.unwrapEvent(envelopes[0], isaac.key).pubkey;
    expect(envelopes.every((w) => verifyEvent(w))).toBe(true);
    expect(JSON.stringify(envelopes)).not.toContain(details.email);
    expect(nip59.unwrapEvent(envelopes[0], isaac.key).content).toContain(details.email);
    expect(nip59.unwrapEvent(envelopes[1], isaac.key).pubkey).toBe(sender);
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it('refuses incomplete or altered files and unapproved download origins', async () => {
    await (
      await prepareRequest(pool, { ...project, email: '', user: alice }, upload)
    )();
    const event = envelopes
      .filter((w) => w.tags[0][1] === isaac.pubkey)
      .map((w) => nip59.unwrapEvent(w, isaac.key))
      .find((e) => e.kind === 15) as NostrEvent;
    const get = vi
      .fn()
      .mockResolvedValueOnce(new Response(encrypted.slice(1)))
      .mockResolvedValueOnce(new Response(new Uint8Array(encrypted.byteLength)));
    vi.stubGlobal('fetch', get);
    await expect(
      fetchModel({ ...event, content: 'https://example.com/design.stl' })
    ).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    await expect(fetchModel(event)).rejects.toThrow('File mismatch');
    await expect(fetchModel(event)).rejects.toThrow('File mismatch');
  });
});

it('rejects degenerate triangles with a specific repair message', () => {
  const invalid = positions.slice();
  invalid.set([0, 0, 0], 3);
  expect(() => parseSTL(cleanSTL({ ...model, positions: invalid }))).toThrow(/zero-area triangle/);
});
it('rejects missing guest contact information before any upload', async () => {
  await expect(prepareRequest(pool, { ...project, email: '' }, upload)).rejects.toThrow();
  expect(upload).not.toHaveBeenCalled();
});
it('includes a validated backup email only inside a submitted signed-in quote', async () => {
  const details = { ...project, user: alice, email: 'alex@example.com', model: undefined };
  await expect(prepareRequest(pool, { ...details, email: 'invalid' }, upload)).rejects.toThrow();
  await (
    await prepareRequest(pool, details, upload)
  )();
  expect(nip59.unwrapEvent(envelopes[0], isaac.key).content).toContain(details.email);
  expect(JSON.stringify(envelopes)).not.toContain(details.email);
});
it('falls back to shop relays for an unusable inbox list', async () => {
  const { inboxRelays } = await import('../dmInbox');
  const { SHOP_RELAYS } = await import('../shopRelays');
  const list = await isaac.signer.signEvent({
    kind: 10050,
    created_at: 1,
    tags: [['relay', 'wss://']],
    content: '',
  });
  expect(inboxRelays([list], isaac.pubkey)).toEqual(SHOP_RELAYS);
});
