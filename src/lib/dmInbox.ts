import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';
import { SHOP_RELAYS } from './shopRelays';

export function inboxRelays(events: NostrEvent[], pubkey: string) {
  const list = events.find(
    (event) => event.kind === 10050 && event.pubkey === pubkey && verifyEvent(event)
  );
  // The shop owner currently has no dedicated inbox list. Use the same
  // relays the storefront listens on until he publishes one.
  if (!list) return [...SHOP_RELAYS];
  const relays = list.tags
    .filter(
      ([name, url]) => name === 'relay' && URL.canParse(url) && new URL(url).protocol === 'wss:'
    )
    .map(([, url]) => url)
    .slice(0, 10);
  return relays.length ? relays : [...SHOP_RELAYS];
}

// Legacy unsigned seals may have no id. Keep them and their wrap checkpoint.
export function cacheableMessage(message: { kind: number; id?: string }) {
  return (message.kind === 4 || message.kind === 13) && !message.id?.startsWith('optimistic-');
}

// Checkpoints belong to the encrypted message cache, never to project data.
// A capped scan resumes at its oldest complete page on the next load.
export type RelayCheckpoints = Record<
  string,
  { synced: number; backfill?: { until: number; started: number; skippedBoundary?: boolean } }
>;
const overlap = 2 * 24 * 60 * 60;
// Each relay may return a different time range. A single cursor over merged
// pages can skip an entire interval on the busiest relay.
export async function inboxHistory(
  pool: NPool,
  relays: string[],
  recipient: string,
  since: number,
  limits: { batch: number; total: number; timeout: number },
  isCurrent: () => boolean,
  progress: (count: number) => void,
  previous: RelayCheckpoints = {},
  known: ReadonlySet<string> = new Set()
) {
  const events = new Map<string, NostrEvent>();
  const sources = new Map<string, Set<string>>();
  const now = Math.floor(Date.now() / 1000);
  const checkpoints = { ...previous };
  let complete = true;
  await Promise.all(
    relays.map(async (relay) => {
      const prior = previous[relay];
      const started = prior?.backfill?.started ?? now;
      let until = prior?.backfill?.until;
      let skippedBoundary = prior?.backfill?.skippedBoundary ?? false;
      const start = prior ? Math.max(0, prior.synced - overlap) : since;
      try {
        const connection = pool.relay(relay);
        // Refresh the newest page before resuming an older cursor. The
        // checkpoint still covers the original start, so the next normal scan
        // will revisit the full recent interval, even after a busy backfill.
        const resume = Boolean(prior?.backfill);
        for (
          let offset = resume ? -limits.batch : 0;
          offset < limits.total && isCurrent();
          offset += limits.batch
        ) {
          const recent = offset < 0;
          const limit = Math.min(limits.batch, limits.total - Math.max(0, offset));
          const batch: NostrEvent[] = [];
          let ended = false;
          // NPool.query returns partial results on timeouts. Require an actual
          // end-of-stored-events marker before advancing the inbox watermark.
          const filter = {
            kinds: [1059],
            '#p': [recipient],
            since: recent ? Math.max(0, started - overlap) : start,
            limit,
            ...(recent || until === undefined ? {} : { until }),
          };
          for await (const msg of connection.req([filter], {
            signal: AbortSignal.timeout(limits.timeout),
          })) {
            if (!isCurrent()) return;
            if (msg[0] === 'EOSE') {
              ended = true;
              break;
            }
            if (msg[0] === 'EVENT') batch.push(msg[2]);
            if (batch.length > limit) break;
          }
          if (!isCurrent()) return;
          for (const event of batch) {
            if (known.has(event.id) || event.tags?.some(([k, v]) => k === 'k' && v === '30078'))
              continue;
            events.set(event.id, event);
            const origins = sources.get(event.id) ?? new Set<string>();
            origins.add(relay);
            sources.set(event.id, origins);
          }
          progress(Math.min(events.size, limits.total));
          if (recent) {
            if (!ended || batch.length === limit) complete = false;
            continue;
          }
          if (!ended) {
            complete = false;
            return;
          }
          if (batch.length < limit) {
            if (skippedBoundary) {
              // A full second may conceal more messages. Finish this scan but
              // retry from the original watermark on the next refresh.
              complete = false;
              checkpoints[relay] = { synced: prior?.synced ?? Math.max(0, since) };
            } else checkpoints[relay] = { synced: started };
            return;
          }
          const oldest = Math.min(...batch.map((e) => e.created_at));
          if (until !== undefined && oldest >= until) {
            if (oldest > until || until <= start) break;
            skippedBoundary = true;
            until--;
          } else {
            until = oldest;
          }
          if (offset + limit >= limits.total) {
            checkpoints[relay] = {
              synced: prior?.synced ?? Math.max(0, since),
              backfill: { until, started, skippedBoundary },
            };
          }
        }
      } catch {
        /* Incomplete reads must be retried on the next sync. */
      }
      complete = false;
    })
  );
  const sorted = [...events.values()].sort((a, b) => b.created_at - a.created_at);
  // Preserve the previous cursor on every relay that supplied a wrap we
  // could not read. Healthy relays can still make progress independently.
  const retry = (id: string) => {
    complete = false;
    for (const relay of sources.get(id) ?? []) {
      if (previous[relay]) checkpoints[relay] = previous[relay];
      else delete checkpoints[relay];
    }
  };
  for (const event of sorted.slice(limits.total)) retry(event.id);
  return {
    get complete() {
      return complete && relays.length > 0;
    },
    checkpoints,
    events: sorted.slice(0, limits.total),
    retry,
  };
}
