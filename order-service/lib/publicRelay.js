import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import WebSocket from 'ws';

// Keep DNS validation in the actual connection lookup. Never re-resolve a
// pre-inspected hostname or follow redirects to addresses on the private LAN.
export function publicLookup(host, options, callback, resolve = lookup) {
  resolve(host, { all: true }, (error, answers) => {
    if (error) return callback(error);
    const safe = answers.filter(({ address }) => {
      const ip = ipaddr.parse(address);
      return (
        ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3))
      );
    });
    if (!safe.length) return callback(new Error('No public relay address'));
    if (options.all) return callback(null, safe);
    callback(null, safe[0].address, safe[0].family);
  });
}

export function isPublicRelayUrl(value) {
  try {
    const url = new URL(value);
    // Reject literals since Node can bypass lookup for them.
    return (
      url.protocol === 'wss:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !isIP(url.hostname.replace(/[\[\]]/g, ''))
    );
  } catch {
    return false;
  }
}

export class PublicRelaySocket extends WebSocket {
  constructor(url) {
    if (!isPublicRelayUrl(url)) throw new Error('Invalid relay URL');
    super(url, { lookup: publicLookup, followRedirects: false, handshakeTimeout: 5000 });
  }
}

export function listedRelays(events, pubkey) {
  // The verified pool supplies only authenticated events. Prefer NIP-17
  // inboxes, with a fallback to NIP-65 read relays.
  for (const kind of [10050, 10002]) {
    const list = events
      .filter((e) => e.pubkey === pubkey && e.kind === kind)
      .sort((a, b) => b.created_at - a.created_at)[0];
    const urls = list?.tags
      .filter(
        ([tag, url, mode]) =>
          (kind === 10050 ? tag === 'relay' : tag === 'r' && mode !== 'write') &&
          isPublicRelayUrl(url)
      )
      .map(([, url]) => url);
    if (urls?.length) return [...new Set(urls)].slice(0, 4);
  }
  return [];
}
