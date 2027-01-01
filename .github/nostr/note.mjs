import { decode, neventEncode } from 'nostr-tools/nip19';
import { verifyEvent, getEventHash } from 'nostr-tools/pure';

export const shop = decode('npub1yy0nyk6nj6tg4sx8nd7q5qcdw6pqd5e2cc0e8u2rmcgjhpvm63hsk67xe5').data;
const website = 'RobotechyShop/robotechy-website';
const app = 'RobotechyShop/robotechy-app';
const relays = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];

export function buildNote(repo, tag, release) {
  if (
    ![app, website].includes(repo) ||
    !/^v?\d+\.\d+\.\d+$/.test(tag) ||
    release.tag_name !== tag ||
    release.draft !== false ||
    release.prerelease !== false ||
    !Date.parse(release.published_at)
  )
    throw Error('Expected a published stable release');

  // Private app notes are never a fallback. Only publish an explicitly delimited public summary.
  const body = release.body || '';
  const publicPart = body.match(/<!-- public-nostr -->([\s\S]*?)<!-- end-public-nostr -->/);
  const source = publicPart?.[1] ?? (repo === website ? body : '');
  const highlights = source
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/\r?\n/)
    .filter((line) => /^[-*] /.test(line))
    .map((line) =>
      line
        .slice(2)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*|`/g, '')
        .replace(/\s*\(#\d+\)\s*$/, '')
        .trim()
    )
    .filter((line) => line && line.length <= 240 && !/https?:|@|nsec1|bunker:\/\//i.test(line))
    .slice(0, 5)
    .map((line) => '• ' + line)
    .join('\n');
  const product = repo === app ? 'app' : 'website';
  const link =
    repo === app
      ? 'https://www.robotechy.com'
      : 'https://github.com/' + repo + '/releases/tag/' + tag;
  const content = [
    'Robotechy ' + product + ' ' + tag + ' ⚡',
    highlights,
    link,
    '#Robotechy #Nostr',
  ]
    .filter(Boolean)
    .join('\n\n');
  // Re-running an unchanged release produces the same signed event ID.
  return {
    kind: 1,
    pubkey: shop,
    created_at: Math.floor(Date.parse(release.published_at) / 1000),
    tags: [
      ['t', 'robotechy'],
      ['t', 'nostr'],
      ['r', link],
    ],
    content,
  };
}

export async function publish(note, signer, pool) {
  if (note.kind !== 1 || note.pubkey !== shop) throw Error('Unexpected note');
  return signAndDeliver(note, signer, pool);
}

export async function signAndDeliver(note, signer, pool) {
  const author = note.pubkey;
  const id = getEventHash(note);
  if ((await signer.getPublicKey()) !== author) throw Error('Wrong shop');
  const signed = JSON.parse(JSON.stringify(await signer.signEvent(note)));
  if (!verifyEvent(signed) || signed.id !== id) throw Error('Signer changed the note');
  const results = await Promise.allSettled(
    relays.map(async (url) => {
      const relay = await pool.ensureRelay(url, { connectionTimeout: 10000 });
      relay.publishTimeout = 15000;
      await relay.publish(signed);
      return url;
    })
  );
  const accepted = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (accepted.length < 2) throw Error('Insufficient relay acknowledgements');
  return 'https://njump.me/' + neventEncode({ id, author, relays: accepted });
}

// After the first approval the persistent client key authenticates subsequent runs.
export async function pairForNotes(signer, pointer, repo) {
  if (!pointer.secret) return;
  const label = repo === app ? 'Robotechy app releases' : 'Robotechy website releases';
  const reply = await signer.sendRequest('connect', [
    pointer.pubkey,
    pointer.secret,
    'get_public_key,sign_event:1',
    JSON.stringify({ name: label }),
  ]);
  if (reply !== 'ack' && reply !== pointer.secret) throw Error('Pairing declined');
}
