// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NPool } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, nip19, nip59, verifyEvent } from 'nostr-tools';
import { strFromU8, unzipSync } from 'fflate';
import { prusaProject } from './prusa';
import { defaultFilament, filamentName } from './estimate';
import { cleanSTL, parseSTL, rotate } from './model';
import { readProjects, shareProject } from './projects';
import { prepareRequest } from './request';
import { printAttachment } from './preview';
import { printFolders } from './inbox';
import type { DMContextType } from '@/contexts/DMContext';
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
    const [parent, file] = envelopes.map((w) => nip59.unwrapEvent(w, isaac.key));
    expect(printAttachment(file)).toMatchObject({ filament: project.filament, infill: 30 });
    expect(JSON.stringify(envelopes)).not.toContain('Neon Green');
    expect(file.tags).toContainEqual(['e', parent.id, '', 'reply']);
    expect(parent.tags).toContainEqual(['model-x', file.tags.find((t) => t[0] === 'x')?.[1]]);
    const threads = new Map([
      [
        sender,
        {
          messages: [file, parent].map((decryptedEvent) => ({
            kind: 13,
            pubkey: sender,
            decryptedEvent,
          })),
        },
      ],
    ]) as unknown as DMContextType['messages'];
    expect(printFolders(threads, isaac.pubkey).get(sender)?.[0]).toMatchObject({
      file,
      filament: project.filament,
      infill: 30,
    });
    expect(printFolders(threads, alice.pubkey).size).toBe(0);
  });
  it('includes the selected method and estimate in the encrypted quote without an address', async () => {
    const method = {
      id: 'parcel',
      title: 'Parcel service',
      pubkey: isaac.pubkey,
      price: { amount: '5.00', currency: 'GBP' },
      countries: ['GB'],
      regions: [],
    };
    const send = await prepareRequest(
      pool,
      { ...project, email: 'guest@example.com', postage: { method } },
      upload
    );
    await send();
    expect(JSON.stringify(envelopes)).not.toContain(method.title);
    const summary = nip59.unwrapEvent(envelopes[0], isaac.key);
    expect(summary.content).toContain('Postage · Parcel service · £5.00');
    expect(summary.content).toContain('Estimated total with postage · £');
    expect(summary.content).not.toContain('United Kingdom');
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
describe('encrypted cross-device projects', () => {
  const draft = { ...project, id: crypto.randomUUID() };
  const relayPool = {
    event: publish,
    relay: () => ({
      async *req() {
        for (const envelope of envelopes) yield ['EVENT', 'test', envelope];
        yield ['EOSE', 'test'];
      },
    }),
  } as unknown as NPool;
  const load = (user: typeof alice) => readProjects(relayPool, user, new AbortController().signal);
  it('validates the entire project before uploading a model', async () => {
    for (const invalid of [
      { name: ' ' },
      { name: 'x'.repeat(81) },
      { id: 'not-an-id' },
      { notes: 'x'.repeat(1601) },
      { infill: 3 },
      { filament: { ...draft.filament, name: 'Unknown' } },
    ]) {
      await expect(
        shareProject(relayPool, alice, { ...draft, ...invalid }, upload)
      ).rejects.toThrow();
    }
    expect(upload).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  it('reaches older projects after a crowded second and reports partial history', async () => {
    await shareProject(relayPool, alice, draft, upload);
    const boundary = Math.floor(Date.now() / 1000) + 1;
    const crowded = {
      relay: () => ({
        async *req([{ until }]: [{ until?: number }]) {
          if (until === boundary - 1) yield ['EVENT', 'sub', envelopes[0]];
          else
            for (let i = 0; i < 100; i++)
              yield [
                'EVENT',
                'sub',
                { kind: 1059, id: String(i), content: 'junk', created_at: boundary },
              ];
          yield ['EOSE', 'sub'];
        },
      }),
    } as unknown as NPool;
    const result = await readProjects(crowded, isaac, new AbortController().signal);
    expect(result.partial).toBe(true);
    expect(result.folders.get(alice.pubkey)?.[0].name).toBe(draft.name);
  });
  it('discards a signed non-ciphertext wrap without prompting the project signer', async () => {
    const user = { ...isaac, signer: new NSecSigner(isaac.key) };
    const decrypt = vi.spyOn(user.signer.nip44!, 'decrypt');
    envelopes.push(
      await alice.signer.signEvent({
        kind: 1059,
        created_at: 1,
        content: 'junk',
        tags: [
          ['p', isaac.pubkey],
          ['k', '30078'],
        ],
      })
    );
    expect((await load(user)).partial).toBe(false);
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('keeps a signer failure visible even on otherwise complete relays', async () => {
    await shareProject(relayPool, alice, draft, upload);
    const user = { ...isaac, signer: new NSecSigner(isaac.key) };
    vi.spyOn(user.signer.nip44!, 'decrypt').mockRejectedValue(Error('signer unavailable'));
    expect((await load(user)).partial).toBe(true);
  });
  it('opens from a second signer and from the shop without a chat message or exposed metadata', async () => {
    await shareProject(relayPool, alice, draft, upload);
    expect(envelopes).toHaveLength(2);
    expect(
      envelopes.map(
        (e) => nip59.unwrapEvent(e, e.tags[0][1] === isaac.pubkey ? isaac.key : alice.key).kind
      )
    ).toEqual([30078, 30078]);
    for (const value of [draft.name, draft.id, draft.filename, draft.notes, 'blossom'])
      expect(JSON.stringify(envelopes)).not.toContain(value);
    const fresh = { ...alice, signer: new NSecSigner(alice.key) };
    const customer = (await load(fresh)).folders.get(alice.pubkey)!;
    expect(customer).toHaveLength(1);
    expect(customer[0]).toMatchObject({
      name: draft.name,
      notes: draft.notes,
      infill: 30,
      type: 'Draft',
    });
    expect((await load(isaac)).folders.get(alice.pubkey)).toEqual(customer);
    expect((await load(identity())).folders.size).toBe(0);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(encrypted))
    );
    expect((await fetchModel(customer[0].file!)).dimensions).toEqual(model.dimensions);
  });
  it('exports verified, rotated geometry and only the selected public settings to PrusaSlicer', async () => {
    await shareProject(relayPool, alice, draft, upload);
    const saved = (await load(isaac)).folders.get(alice.pubkey)![0];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(encrypted))
    );
    const mesh = await fetchModel(saved.file!);
    const bytes = prusaProject(mesh, {
      filament: filamentName(saved.filament!),
      infill: saved.infill!,
    });
    const entries = unzipSync(new Uint8Array(bytes));
    expect(Object.keys(entries).sort()).toEqual(
      [
        '[Content_Types].xml',
        '_rels/.rels',
        '3D/3dmodel.model',
        'Metadata/Slic3r_PE.config',
        'Metadata/Slic3r_PE_model.config',
      ].sort()
    );
    const content = Object.values(entries)
      .map((part) => strFromU8(part))
      .join('');
    for (const value of [
      draft.notes,
      draft.name,
      draft.filename,
      draft.id,
      alice.pubkey,
      isaac.pubkey,
      saved.file!.content,
      saved.file!.tags.find((t) => t[0] === 'decryption-key')![1],
      'source_file',
      'gcode',
    ])
      expect(content).not.toContain(value);
    const geometry = strFromU8(entries['3D/3dmodel.model']);
    expect(geometry).toContain('transform="1 0 0 0 1 0 0 0 1 125 105 0"');
    const vertices = Array.from(
      geometry.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g),
      (m) => m.slice(1).map(Number)
    );
    const triangles = Array.from(
      geometry.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g),
      (m) => m.slice(1).map(Number)
    );
    expect(vertices).toHaveLength(4);
    expect(triangles.flat().flatMap((index) => vertices[index])).toEqual(
      Array.from(model.positions)
    );
    const config = strFromU8(entries['Metadata/Slic3r_PE.config']);
    for (const line of [
      'bed_shape = 0x0,250x0,250x210,0x210',
      'filament_colour = #9EFE09',
      'filament_type = PETG',
      'filament_settings_id = Prusa PETG Neon Green',
      'fill_density = 30%',
      'layer_height = 0.2',
    ])
      expect(config).toContain(line);
  });
  it('allows only supported settings and converts PLA+ to the generic PLA family', () => {
    const filament = 'Overture PLA+ Space Grey';
    const file = prusaProject(model, { filament, infill: 100 });
    const config = strFromU8(unzipSync(new Uint8Array(file))['Metadata/Slic3r_PE.config']);
    expect(config).toContain('filament_type = PLA\n');
    expect(config).toContain('filament_settings_id = ' + filament);
    expect(config).toContain('fill_density = 100%');
    expect(() =>
      prusaProject(model, { filament: filament + '\n; post_process = invalid', infill: 30 })
    ).toThrow();
    expect(() => prusaProject(model, { filament, infill: 999 })).toThrow();
  });
  it('separates revisions, owner designs and customer drafts and rejects impersonation', async () => {
    const other = identity();
    await shareProject(relayPool, isaac, draft, upload, alice.pubkey);
    expect(envelopes[0].tags[0][1]).toBe(alice.pubkey);
    expect(envelopes[1].tags[0][1]).toBe(isaac.pubkey);
    await shareProject(relayPool, isaac, draft, upload);
    expect((await load(alice)).folders.get(alice.pubkey)?.[0].type).toBe('From Isaac');
    expect((await load(isaac)).folders.size).toBe(2);
    expect((await load(other)).folders.size).toBe(0);
    await expect(shareProject(relayPool, alice, draft, upload, other.pubkey)).rejects.toThrow();
    await expect(
      shareProject(relayPool, { ...alice, signer: other.signer }, draft, upload)
    ).rejects.toThrow();
  });
  it('breaks timestamp ties deterministically and handles partial delivery', async () => {
    const brief = { ...draft, model: undefined };
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await shareProject(relayPool, alice, brief, upload);
      // Same inner event in two different outer envelopes is one version.
      await shareProject(relayPool, alice, brief, upload);
      await shareProject(relayPool, alice, { ...brief, name: 'Changed' }, upload);
      const first = (await load(alice)).folders.get(alice.pubkey);
      expect(first).toHaveLength(1);
      expect(first![0].previous).toHaveLength(1);
      expect(first![0].id < first![0].previous![0].id).toBe(true);
      envelopes.reverse();
      expect((await load(alice)).folders.get(alice.pubkey)).toEqual(first);
      publish.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('offline'));
      await expect(shareProject(relayPool, alice, brief, upload)).rejects.toThrow();
    } finally {
      now.mockRestore();
    }
  });
  it('keeps each customer’s history across authors, including older downloadable files', async () => {
    const bob = identity();
    const time = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(time);
    try {
      await shareProject(relayPool, alice, draft, upload);
      const brief = { ...draft, model: undefined };
      await shareProject(relayPool, bob, { ...brief, name: 'Same UUID, other customer' }, upload);
      now.mockReturnValue(time + 1);
      await shareProject(relayPool, isaac, { ...brief, name: 'Revision' }, upload, alice.pubkey);
      expect((await load(alice)).folders.get(alice.pubkey)?.[0].type).toBe('From Isaac');
      now.mockReturnValue(time + 2);
      await shareProject(relayPool, alice, { ...brief, name: 'Final' }, upload);
      await shareProject(
        relayPool,
        alice,
        { ...brief, id: crypto.randomUUID(), name: 'Independent copy' },
        upload
      );
      envelopes.reverse();
      const shop = (await load(isaac)).folders;
      const own = (await load(alice)).folders;
      expect(own.size).toBe(1);
      expect(shop.get(bob.pubkey)).toMatchObject([
        { name: 'Same UUID, other customer', previous: [] },
      ]);
      for (const folders of [shop, own]) {
        const items = folders.get(alice.pubkey)!;
        expect(items).toHaveLength(2);
        const current = items.find((item) => item.projectId === draft.id)!;
        expect(current).toMatchObject({
          name: 'Final',
          previous: [
            { name: 'Revision', type: folders === shop ? 'Sent to customer' : 'From Isaac' },
            { name: draft.name, type: 'Draft' },
          ],
        });
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => new Response(encrypted))
        );
        expect((await fetchModel(current.previous![1].file!)).dimensions).toEqual(model.dimensions);
      }
    } finally {
      now.mockRestore();
    }
  });
  it('rejects tampered envelopes and reports unavailable relays', async () => {
    await shareProject(relayPool, alice, draft, upload);
    const event = envelopes[0];
    envelopes.splice(
      0,
      envelopes.length,
      JSON.parse(JSON.stringify({ ...event, content: event.content + 'x' }))
    );
    expect((await load(alice)).folders.size).toBe(0);
    await expect(
      readProjects(
        {
          relay: () => ({
            async *req() {
              yield ['CLOSED'];
            },
          }),
        } as unknown as NPool,
        alice,
        new AbortController().signal
      )
    ).rejects.toThrow();
  });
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

it('only accepts bounded inline JPEG frames for a print preview', () => {
  function preview(data: string) {
    return printAttachment({
      kind: 15,
      tags: [
        ['file-type', 'model/stl'],
        ['t', 'robotechy-print-model'],
        ['preview', data],
      ],
    })?.preview;
  }
  const frame = Buffer.from('ffd8ffc000110800c0010003012200021101031101ffd9', 'hex');
  const body = frame.toString('base64');
  expect(preview(body)).toBe('data:image/jpeg;base64,' + body);
  frame[7] = 255;
  expect(preview(frame.toString('base64'))).toBeUndefined();
  expect(preview('https://example.com/track.jpg')).toBeUndefined();
  expect(preview(body.repeat(1024))).toBeUndefined();
  expect(preview('data:image/svg+xml,<svg/>')).toBeUndefined();
});
