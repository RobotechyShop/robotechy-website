import { printAttachment } from './preview';
import type { NostrEvent } from '@nostrify/nostrify';
import { getEventHash } from 'nostr-tools';
import type { DMContextType } from '@/contexts/DMContext';
import { filamentName, type Filament } from './estimate';

import { printOwner } from './owner';

export interface SharedPrint {
  id: string;
  projectId?: string;
  previous?: SharedPrint[];
  name: string;
  date: number;
  type: 'Draft' | 'Print request' | 'From Isaac' | 'Sent to customer';
  notes: string;
  file?: NostrEvent;
  filament?: Filament;
  infill?: number;
  guest?: string;
  awaitingFile?: boolean;
}

function tag(event: NostrEvent, key: string) {
  return event.tags.find(([name]) => name === key)?.[1] ?? '';
}

// Only index one-to-one, decrypted NIP-17 rumors for the current account.
// The conversation, seal author and inner sender must all agree, including after a cache read.
function matches(event: NostrEvent, sender: string, to: string) {
  return (
    (event.kind === 14 || event.kind === 15) &&
    event.pubkey === sender &&
    typeof event.content === 'string' &&
    Number.isSafeInteger(event.created_at) &&
    Array.isArray(event.tags) &&
    event.tags.every((t) => Array.isArray(t) && t.every((s) => typeof s === 'string')) &&
    event.tags.filter(([key]) => key === 'p').length === 1 &&
    tag(event, 'p') === to &&
    event.id === getEventHash(event)
  );
}

export function printFolders(messages: DMContextType['messages'], account: string) {
  const owner = printOwner();
  const folders = new Map<string, SharedPrint[]>();
  if (!owner || !account || account === 'guest') return folders;
  const managing = owner === account;
  for (const [partner, conversation] of messages) {
    if (!/^[0-9a-f]{64}$/.test(partner) || (!managing && partner !== owner)) continue;
    const events = new Map<string, NostrEvent>();
    const attachments = new Map<string, NostrEvent>();
    for (const seal of conversation.messages) {
      const event = seal.decryptedEvent;
      if (seal.kind !== 13 || !event || seal.pubkey !== event.pubkey) continue;
      if (!managing || !matches(event, partner, account)) continue;
      if (event.kind === 15) {
        if (tag(event, 'file-type') !== 'model/stl') continue;
        if (new Set(event.tags.map(([key]) => key)).size !== event.tags.length) continue;
        const parent = tag(event, 'e');
        if (!/^[a-f0-9]{64}$/.test(parent)) continue;
        attachments.set(parent + ':' + tag(event, 'x'), event);
        attachments.set(parent, event);
        continue;
      }
      events.set(event.id, event);
    }
    const items: SharedPrint[] = [];

    for (const event of events.values()) {
      const topic = tag(event, 't');
      const name = tag(event, 'title').trim().slice(0, 80) || 'Custom print';
      const base = { name, id: event.id, date: event.created_at };
      // Older quote messages predate the topic tag.
      if (
        managing &&
        event.kind === 14 &&
        (topic === 'robotechy-print-request' ||
          event.content.startsWith('Custom 3D print · Please confirm pricing\n'))
      ) {
        const guest = event.content.split('\n')[1]?.match(/^Guest · Reply by email to (.+)$/)?.[1];
        const digest = tag(event, 'model-x');
        const file = attachments.get(digest ? event.id + ':' + digest : event.id);
        const settings = file && printAttachment(file);
        items.push({
          ...base,
          type: 'Print request',
          notes: event.content,
          guest,
          file,
          awaitingFile: !!digest && !file,
          filament: settings?.filament,
          infill: settings?.infill,
        });
        continue;
      }
    }
    if (items.length)
      folders.set(
        partner,
        items.sort((a, b) => b.date - a.date)
      );
  }
  return folders;
}

export function sharedRow(item: SharedPrint) {
  return {
    id: item.id,
    previous: item.previous,
    name: item.name,
    type: item.type,
    updated: item.date * 1000,
    notes: item.notes,
    description: item.filament
      ? filamentName(item.filament) + ' · ' + item.infill + '% infill'
      : item.file
        ? 'STL'
        : item.awaitingFile
          ? 'Waiting for project file'
          : 'Design brief',
  };
}
