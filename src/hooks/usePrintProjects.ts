import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { useCurrentUser } from './useCurrentUser';
import { readProjects } from '@/lib/print/projects';
import { printOwner } from '@/lib/print/owner';
export function usePrintProjects(enabled = true) {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  return useQuery({
    queryKey: ['print-projects', user?.pubkey, printOwner()],
    enabled: enabled && !!user && !!printOwner(),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => readProjects(nostr, user!, signal),
  });
}
