import { NSecSigner, type NostrEvent, type NostrSigner, type NPool } from '@nostrify/nostrify';
import { generateSecretKey, getEventHash, nip59, verifyEvent } from 'nostr-tools';
import { z } from 'zod';
import { SHOP_QUERY_TIMEOUT_MS, SHOP_RELAYS } from '@/lib/shopRelays';
import { inboxRelays } from '@/lib/dmInbox';

import { deliveredTotal, postageLabel, type Postage } from './postage';
import { printOwner } from './owner';

import { estimate, filamentName, type Filament } from './estimate';
import { uploadModel } from './attachment';
import { BED, type Model } from './model';

export const guestEmail = z.string().trim().max(254).email();
interface RequestDetails {
  user?: { pubkey: string; signer: NostrSigner };
  name?: string;
  postage?: Postage;
  email: string;
  notes: string;
  model?: Model;
  filament: Filament;
  infill: number;
}

export async function prepareRequest(
  nostr: NPool,
  details: RequestDetails,
  upload: (file: File) => Promise<string[][]>
) {
  const { user, model, filament, infill, notes, email, postage } = details;
  const lines = [
    'Custom 3D print · Please confirm pricing',
    user ? 'Reply via Nostr' : 'Guest · Reply by email to ' + guestEmail.parse(email),
    'Filament · ' + filamentName(filament),
  ];
  if (user && email.trim()) lines.push('Backup email · ' + guestEmail.parse(email));
  if (postage?.method) lines.push('Postage · ' + postageLabel(postage.method));
  if (model) {
    const quote = estimate(model, filament.material, infill);
    if (!quote.fits) throw new Error('Model exceeds build volume');
    lines.push(
      '1 print · ' + infill + '% infill · 0.2 mm layers',
      quote.size + ' · fits ' + BED.join(' × ') + ' mm',
      quote.filament + ' · ' + quote.time,
      'Estimate ' + quote.price + ' before delivery and supports'
    );
    if (postage?.method)
      lines.push('Estimated total with postage · ' + deliveredTotal(quote, postage.method));
  } else if (notes.trim().length < 10) throw new Error('Missing brief');
  if (notes.trim()) lines.push('', notes.trim());

  return prepareDelivery(nostr, user, printOwner(), async (rumor) => {
    const file = model && (await uploadModel(model, upload));
    const digest = file?.tags.find(([key]) => key === 'x')?.[1];
    const summary = rumor(14, lines.join('\n'), [
      ['title', details.name || 'Custom print'],
      ['t', 'robotechy-print-request'],
      ...(digest ? [['model-x', digest]] : []),
    ]);
    if (!model || !file) return [summary];
    const tags = [
      ['e', summary.id, '', 'reply'],
      ['t', 'robotechy-print-model'],
      ['title', 'Print project'],
      ['filament', filamentName(filament)],
      ['infill', String(infill)],
      ...file.tags,
    ];
    if (typeof WebGL2RenderingContext !== 'undefined') {
      try {
        const { renderPreview } = await import('./renderPreview');
        const preview = renderPreview(model, filament.colour);
        if (preview) tags.push(['preview', preview]);
      } catch {
        // A missing or busy GPU must not block delivery of the project.
      }
    }
    return [summary, rumor(15, file.content, tags)];
  });
}

type SignedUser = NonNullable<RequestDetails['user']>;

type Rumor = Omit<NostrEvent, 'sig'>;
async function prepareDelivery(
  nostr: NPool,
  user: SignedUser | undefined,
  to: string,
  compose: (rumor: (kind: number, content: string, tags?: string[][]) => Rumor) => Promise<Rumor[]>
) {
  const signer = user?.signer ?? new NSecSigner(generateSecretKey());
  const pubkey = await signer.getPublicKey();
  if (!to || !signer.nip44 || (user && user.pubkey !== pubkey))
    throw new Error('Cannot sign request');
  const events = await nostr.query([{ kinds: [10050], authors: user ? [to, pubkey] : [to] }], {
    signal: AbortSignal.timeout(SHOP_QUERY_TIMEOUT_MS),
    relays: [...SHOP_RELAYS],
  });
  const relays = inboxRelays(events, to);
  if (!relays.length) throw new Error('No inbox relays');
  const created_at = Math.floor(Date.now() / 1000);
  function rumor(kind: number, content: string, tags: string[][] = []) {
    const event = { kind, created_at, pubkey, content, tags: [['p', to], ...tags] };
    return { ...event, id: getEventHash(event) };
  }
  const messages = await compose(rumor);
  // Sign the inner seal with the active account (or a fresh guest key).
  // Only gift-wrapped kind 1059 envelopes are ever sent to relays.
  async function wrap(message: Rumor, target: string) {
    const content = await signer.nip44!.encrypt(target, JSON.stringify(message));
    const seal = await signer.signEvent({
      kind: 13,
      tags: [],
      content,
      created_at: created_at - Math.floor(Math.random() * 172800),
    });
    if (seal.pubkey !== pubkey || !verifyEvent(seal)) throw new Error('Invalid signature');
    return nip59.createWrap(seal, target);
  }
  const pending: NostrEvent[] = [];
  const copies: NostrEvent[] = [];
  for (const message of messages) {
    pending.push(await wrap(message, to));
    if (user && pubkey !== to) copies.push(await wrap(message, pubkey));
  }
  // A retry reuses the same encrypted envelopes and guest identity, and
  // skips accepted messages if only the attachment failed.
  return async () => {
    while (pending.length) {
      await nostr.event(pending[0], { relays, signal: AbortSignal.timeout(15000) });
      pending.shift();
      const copy = copies.shift();
      if (copy)
        void nostr
          .event(copy, { relays: inboxRelays(events, pubkey), signal: AbortSignal.timeout(15000) })
          .catch(() => {});
    }
  };
}
