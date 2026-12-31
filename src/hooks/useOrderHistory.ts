import { useMemo } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useDMContext } from '@/hooks/useDMContext';
import { printOwner } from '@/lib/print/owner';
import {
  ORDER_MESSAGE_TYPE,
  ORDER_PROCESS_KIND,
  ORDER_STATUS,
  PAYMENT_RECEIPT_KIND,
  parseCommerceAmount,
} from '@/lib/gammaOrderUtils';

export interface Order {
  buyer: string;
  id: string;
  updated: number;
  amount?: number;
  label: string;
  stage: number;
}

function orderUpdate(event: NostrEvent, buyer: string): Order | undefined {
  if (event.tags.filter(([name]) => name === 'p').length !== 1) return;
  const tag = (name: string) => event.tags.find(([key]) => key === name)?.[1];
  const id = tag('order');
  if (typeof id !== 'string' || !id || !Number.isFinite(event.created_at)) return;
  const fromShop = event.pubkey === printOwner() && tag('p') === buyer;
  const fromBuyer = event.pubkey === buyer && tag('p') === printOwner();
  const base = {
    buyer,
    id,
    updated: event.created_at,
    amount: fromShop ? parseCommerceAmount(tag('amount')) : undefined,
  };

  if (fromBuyer && event.kind === PAYMENT_RECEIPT_KIND) {
    return { ...base, label: 'Receipt claimed', stage: 3 };
  }
  if (event.kind !== ORDER_PROCESS_KIND) return;
  const type = tag('type');
  if (fromBuyer && type === ORDER_MESSAGE_TYPE.ORDER_CREATION) {
    return { ...base, label: 'Order placed', stage: 1 };
  }
  if (!fromShop) return;
  switch (type) {
    case ORDER_MESSAGE_TYPE.PAYMENT_REQUEST:
      return { ...base, label: 'Payment requested', stage: 2 };
    case ORDER_MESSAGE_TYPE.STATUS_UPDATE: {
      const status = Object.values(ORDER_STATUS).find((value) => value === tag('status'));
      return {
        ...base,
        label: status ? status[0].toUpperCase() + status.slice(1) : 'Order update',
        stage: 4,
      };
    }
    case ORDER_MESSAGE_TYPE.SHIPPING_UPDATE:
      return { ...base, label: 'Shipping update', stage: 5 };
  }
}

export function useOrderHistory(account: string) {
  const { messages } = useDMContext();
  return useMemo(() => orderHistory(messages, account), [messages, account]);
}
export function orderHistory(
  messages: ReturnType<typeof useDMContext>['messages'],
  account: string
) {
  const shop = account === printOwner();
  const byId = new Map<string, Order>();
  for (const [partner, thread] of messages) {
    if (!shop && partner !== printOwner()) continue;
    const buyer = shop ? partner : account;
    if (!/^[a-f0-9]{64}$/.test(buyer) || buyer === printOwner()) continue;
    for (const seal of thread.messages) {
      const event = seal.decryptedEvent;
      if (
        seal.kind !== 13 ||
        !event ||
        event.pubkey !== seal.pubkey ||
        (event.kind !== ORDER_PROCESS_KIND && event.kind !== PAYMENT_RECEIPT_KIND)
      )
        continue;
      const update = orderUpdate(event, buyer);
      if (!update) continue;

      // Order IDs are customer-supplied. Never merge across conversations.
      const key = buyer + ':' + update.id;
      const previous = byId.get(key);
      if (!previous) {
        byId.set(key, update);
        continue;
      }
      // A buyer's receipt alone cannot establish or override the shop's status.
      const authoritative = update.stage >= 4;
      const wasAuthoritative = previous.stage >= 4;
      const newer =
        update.updated > previous.updated ||
        (update.updated === previous.updated && update.stage > previous.stage);
      if (authoritative !== wasAuthoritative ? authoritative : newer) {
        byId.set(key, { ...update, amount: update.amount ?? previous.amount });
      } else {
        previous.amount ??= update.amount;
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.updated - a.updated);
}
