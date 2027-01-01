import { UserRound } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import type { CustomerProfile } from '@/hooks/useCustomers';

export function CustomerIdentity({
  customer,
  large = false,
}: {
  customer: CustomerProfile;
  large?: boolean;
}) {
  const { name, npub, guest, metadata } = customer;
  const picture = metadata?.picture;
  return (
    <span className="flex min-w-0 items-center gap-3 text-left">
      <Avatar className={large ? 'size-16' : 'size-10'}>
        {picture && /^https:\/\//i.test(picture) && (
          <AvatarImage src={picture} referrerPolicy="no-referrer" alt="" />
        )}
        <AvatarFallback className="bg-robotechy-green/15 text-foreground text-sm font-semibold">
          {guest ? (
            <UserRound size={18} />
          ) : (
            name
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part[0])
              .join('')
              .toUpperCase()
          )}
        </AvatarFallback>
      </Avatar>
      <span className="min-w-0">
        <span
          className={
            large ? 'block text-2xl font-bold break-words' : 'block font-semibold text-sm truncate'
          }
        >
          {name}
        </span>
        <span
          className={
            'block text-xs text-muted-foreground ' + (large ? 'break-all select-all' : 'truncate')
          }
          title={guest || npub}
        >
          {guest || (large ? npub : npub.slice(0, 12) + '…' + npub.slice(-6))}
        </span>
      </span>
    </span>
  );
}
