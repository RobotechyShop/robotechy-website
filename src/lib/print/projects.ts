import type { NostrSigner, NPool, NostrEvent } from '@nostrify/nostrify';
import { finalizeEvent, generateSecretKey, getEventHash, nip44, verifyEvent } from 'nostr-tools';
import { z } from 'zod';
import { SHOP_RELAYS } from '@/lib/shopRelays';
import { printOwner } from './owner';
import { uploadModel } from './attachment';
import { filamentName, filaments, infillOptions, type Filament } from './estimate';
import type { Model } from './model';
import type { SharedPrint } from './inbox';
export interface Draft {
  model?: Model;
  filename: string;
  filament: Filament;
  infill: number;
  notes: string;
}
export type Project = Draft & { id: string; name: string; owner: string; updated: number };
type Account = { pubkey: string; signer: NostrSigner };
type Upload = (file: File) => Promise<string[][]>;
const kind = 30078;
const prefix = 'robotechy-print/';
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.object({
  kind: z.literal(kind),
  pubkey: hex,
  id: hex,
  created_at: z.number().int().nonnegative(),
  tags: z.array(z.array(z.string().max(1600)).min(2).max(3)).max(25),
  content: z.string().max(512),
});
type Entry = z.infer<typeof record>;
const tag = (entry: Entry, key: string) => entry.tags.find(([k]) => k === key)?.[1] ?? '';
const randomTime = () => Math.floor(Date.now() / 1000 - Math.random() * 172800);
const ttl = () => AbortSignal.timeout(15000);

// The logical record is NIP-78. NIP-59 hides both its author and the stable
// project identifier. Only the recipient and generic inner kind are routable.
async function wrap(user: Account, to: string, entry: Entry) {
  const content = await user.signer.nip44!.encrypt(to, JSON.stringify(entry));
  const seal = await user.signer.signEvent({
    kind: 13,
    tags: [],
    created_at: randomTime(),
    content,
  });
  if (
    seal.pubkey !== entry.pubkey ||
    seal.content !== content ||
    seal.kind !== 13 ||
    !verifyEvent(seal)
  )
    throw Error('Invalid seal');
  const key = generateSecretKey();
  return finalizeEvent(
    {
      kind: 1059,
      created_at: randomTime(),
      tags: [
        ['p', to],
        ['k', String(kind)],
      ],
      content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(key, to)),
    },
    key
  );
}

export async function shareProject(
  pool: NPool,
  user: Account,
  project: Draft & { id: string; name: string },
  upload: Upload,
  customer?: string
) {
  const owner = printOwner();
  if (
    !owner ||
    !user.signer.nip44 ||
    (await user.signer.getPublicKey()) !== user.pubkey ||
    (customer !== undefined &&
      (user.pubkey !== owner || !hex.safeParse(customer).success || customer === owner))
  )
    throw Error('Invalid project account');
  const to = customer ?? owner;
  const filament = filamentName(project.filament);
  if (
    !infillOptions.includes(project.infill) ||
    !filaments.some((f) => filamentName(f) === filament)
  )
    throw Error('Invalid print settings');
  // Validate all customer input before uploading anything to Blossom.
  const updated = Date.now();
  const data = record.omit({ id: true }).parse({
    kind,
    created_at: Math.floor(updated / 1000),
    pubkey: user.pubkey,
    content: '',
    tags: [
      ['d', prefix + z.string().uuid().parse(project.id)],
      ['p', to],
      ['ms', String(updated)],
      ['title', z.string().trim().min(1).max(80).parse(project.name)],
      ['filament', filament],
      ['infill', String(project.infill)],
      ['description', project.notes],
    ],
  });
  if (project.model) {
    const file = await uploadModel(project.model, upload);
    data.content = file.content;
    data.tags.push(...file.tags);
  }
  const entry = record.parse({ ...data, id: getEventHash(data) });
  // Require acknowledgement for each intended reader. Reusing a project ID
  // makes a retry after partial delivery another version of the same project.
  const envelopes = [];
  for (const target of new Set([to, user.pubkey])) envelopes.push(await wrap(user, target, entry));
  for (const event of envelopes)
    await pool.event(event, { relays: [...SHOP_RELAYS], signal: ttl() });
  return updated;
}

async function unwrap(user: Account, event: NostrEvent) {
  if (
    event.kind !== 1059 ||
    // Ignore obvious non-NIP-44 payloads before prompting the signer.
    event.content.length < 132 ||
    !/^[A-Za-z0-9+/]+=*$/.test(event.content) ||
    !event.tags.some(([k, v]) => k === 'p' && v === user.pubkey) ||
    !event.tags.some(([k, v]) => k === 'k' && v === String(kind)) ||
    !verifyEvent(event)
  )
    return;
  const decrypt = user.signer.nip44!;
  const seal = JSON.parse(await decrypt.decrypt(event.pubkey, event.content)) as NostrEvent;
  if (seal.kind !== 13 || seal.tags.length || !verifyEvent(seal)) return;
  const data = record.parse(JSON.parse(await decrypt.decrypt(seal.pubkey, seal.content)));
  if (
    data.pubkey !== seal.pubkey ||
    data.id !== getEventHash(data) ||
    !tag(data, 'd').startsWith(prefix)
  )
    return;
  const owner = printOwner(),
    recipient = tag(data, 'p');
  if (
    !owner ||
    !hex.safeParse(recipient).success ||
    new Set(data.tags.map((t) => t[0])).size !== data.tags.length ||
    ![recipient, data.pubkey].includes(owner) ||
    ![recipient, data.pubkey].includes(user.pubkey)
  )
    return;
  const id = z.string().uuid().parse(tag(data, 'd').slice(prefix.length));
  const date = Number(tag(data, 'ms'));
  if (date > Date.now() + 300000) throw new Error('Project clock out of sync');
  const filament = filaments.find((f) => filamentName(f) === tag(data, 'filament'));
  const infill = Number(tag(data, 'infill'));
  if (
    !Number.isSafeInteger(date) ||
    date < 0 ||
    Math.floor(date / 1000) !== data.created_at ||
    !filament ||
    !infillOptions.includes(infill) ||
    !tag(data, 'title').trim() ||
    tag(data, 'title').length > 80
  )
    return;
  const customer = data.pubkey === owner ? recipient : data.pubkey;
  const item: SharedPrint = {
    id: data.id,
    projectId: id,
    name: tag(data, 'title'),
    date: date / 1000,
    filament,
    infill,
    notes: tag(data, 'description'),
    type:
      data.pubkey !== owner || recipient === owner
        ? 'Draft'
        : user.pubkey === owner
          ? 'Sent to customer'
          : 'From Isaac',
    file: data.content ? { ...data, sig: '' } : undefined,
  };
  return { item, customer, key: [customer, id].join(':') };
}

export async function readProjects(pool: NPool, user: Account, signal: AbortSignal) {
  if (!user.signer.nip44 || (await user.signer.getPublicKey()) !== user.pubkey)
    throw Error('NIP-44 is required');
  const events = new Map<string, NostrEvent>();
  let complete = 0;
  await Promise.all(
    SHOP_RELAYS.map(async (url) => {
      const relay = pool.relay(url);
      let until: number | undefined;
      let skippedBoundary = false;
      try {
        for (let page = 0; page < 10; page++) {
          const filter = {
            kinds: [1059],
            '#p': [user.pubkey],
            '#k': [String(kind)],
            limit: 100,
            ...(until === undefined ? {} : { until }),
          };
          const batch: NostrEvent[] = [];
          let ended = false;
          for await (const message of relay.req([filter], {
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          })) {
            if (message[0] === 'EOSE') {
              ended = true;
              break;
            }
            if (message[0] === 'EVENT') batch.push(message[2]);
            if (batch.length > 100) break;
          }
          for (const event of batch) events.set(event.id, event);
          if (!ended) return;
          if (batch.length < 100) {
            if (!skippedBoundary) complete++;
            return;
          }
          const oldest = Math.min(...batch.map((e) => e.created_at));
          // 'until' is inclusive. Try the boundary twice to gather ties, then
          // step past a full second while keeping the partial-history warning.
          if (until !== undefined && oldest >= until) {
            if (oldest > until || until === 0) return;
            skippedBoundary = true;
            until--;
          } else {
            until = oldest;
          }
        }
      } catch {
        /* Allow other relays to serve their copies. */
      }
    })
  );
  signal.throwIfAborted();
  if (!complete && !events.size) throw Error('No project relay responded');
  // Each side can publish revisions. Group only after verifying the author and
  // recipient, and deduplicate rewrapped copies by the inner record hash.
  const groups = new Map<string, { customer: string; versions: Map<string, SharedPrint> }>();
  let skipped = false;
  for (const event of events.values()) {
    signal.throwIfAborted();
    try {
      const row = await unwrap(user, event);
      if (!row) continue;
      const group = groups.get(row.key) ?? {
        customer: row.customer,
        versions: new Map<string, SharedPrint>(),
      };
      group.versions.set(row.item.id, row.item);
      groups.set(row.key, group);
    } catch {
      skipped = true;
    }
  }
  const folders = new Map<string, SharedPrint[]>();
  for (const { versions, customer } of groups.values()) {
    const [latest, ...previous] = [...versions.values()].sort(
      (a, b) => b.date - a.date || a.id.localeCompare(b.id)
    );
    const items = folders.get(customer) ?? [];
    items.push({ ...latest, previous });
    folders.set(customer, items);
  }
  return { folders, partial: skipped || complete < SHOP_RELAYS.length };
}
