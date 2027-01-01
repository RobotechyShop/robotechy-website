import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { NSchema as n, type NostrMetadata } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { useDMContext } from '@/hooks/useDMContext';
import { usePrintProjects } from './usePrintProjects';
import { printFolders, type SharedPrint } from '@/lib/print/inbox';
import { printOwner } from '@/lib/print/owner';
import { SHOP_RELAYS } from '@/lib/shopRelays';
import { genUserName } from '@/lib/genUserName';

export interface CustomerProfile {
  pubkey: string;
  npub: string;
  name: string;
  metadata?: NostrMetadata;
  guest?: string;
}

export interface Customer extends CustomerProfile {
  projects: SharedPrint[];
  lastActivity: number;
}

export function customerSearchText(customer: CustomerProfile) {
  return [
    customer.name,
    customer.npub,
    customer.metadata?.name,
    customer.metadata?.nip05,
    customer.guest,
  ].join(' ');
}

// One public metadata query for the whole list. Guest email, names and search
// terms stay in the browser. Keep the authenticated key as the customer ID.
export function useCustomerProfiles(keys: string[]) {
  const { nostr } = useNostr();
  const authors = [...new Set(keys)].sort();
  const { data } = useQuery({
    queryKey: ['nostr', 'customer-profiles', authors],
    enabled: authors.length > 0,
    staleTime: 300000,
    retry: false,
    queryFn: async ({ signal }) => {
      const events = await nostr.query([{ kinds: [0], authors }], {
        relays: [...SHOP_RELAYS],
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      });
      const profiles = new Map<string, NostrMetadata>();
      for (const event of events.sort((a, b) => b.created_at - a.created_at)) {
        if (profiles.has(event.pubkey)) continue;
        const parsed = n.json().pipe(n.metadata()).safeParse(event.content);
        if (parsed.success) profiles.set(event.pubkey, parsed.data);
      }
      return profiles;
    },
  });
  return new Map(
    authors.map((pubkey) => {
      const metadata = data?.get(pubkey);
      const name = metadata?.display_name?.trim() || metadata?.name?.trim() || genUserName(pubkey);
      return [pubkey, { pubkey, npub: nip19.npubEncode(pubkey), name, metadata }];
    })
  );
}

export function useShopCustomers() {
  const { messages, loadingPhase } = useDMContext();
  const owner = printOwner();
  const projects = usePrintProjects();
  const folders = useMemo(() => {
    const rows = printFolders(messages, owner);
    for (const [key, items] of projects.data?.folders ?? []) {
      if (key !== owner) rows.set(key, [...(rows.get(key) ?? []), ...items]);
    }
    return rows;
  }, [messages, owner, projects.data]);
  const profiles = useCustomerProfiles(
    [...folders.keys()].filter((key) => !folders.get(key)?.every((row) => row.guest))
  );
  const customers: Customer[] = [...folders].map(([pubkey, items]) => ({
    ...(profiles.get(pubkey) ?? { pubkey, npub: '', name: 'Guest', guest: items[0]?.guest }),
    projects: items,
    lastActivity: Math.max(...items.map((p) => p.date)),
  }));
  return {
    customers,
    loading: projects.isFetching || loadingPhase !== 'ready',
    incomplete: projects.isError || projects.data?.partial,
  };
}
