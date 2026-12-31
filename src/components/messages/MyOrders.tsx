import { ChevronRight } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useDMContext } from '@/hooks/useDMContext';
import { useMessagesDrawer } from '@/hooks/useMessagesDrawer';
import { printOwner } from '@/lib/print/owner';
import { useOrderHistory, type Order } from '@/hooks/useOrderHistory';
import { useCustomerProfiles } from '@/hooks/useCustomers';
import { CustomerIdentity } from '@/components/customers/CustomerIdentity';

export function OrderList({
  orders,
  showCustomers = false,
  onSelect,
}: {
  orders: Order[];
  showCustomers?: boolean;
  onSelect: (order: Order) => void;
}) {
  const profiles = useCustomerProfiles(showCustomers ? orders.map((o) => o.buyer) : []);
  return (
    <ul className="divide-y">
      {orders.map((order) => {
        const { buyer, id, label, updated, amount } = order;
        return (
          <li key={buyer + ':' + id}>
            <button
              className="flex items-center gap-3 w-full rounded-md text-left p-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onSelect(order)}
            >
              <span className="flex-1 min-w-0 space-y-1">
                {showCustomers && <CustomerIdentity customer={profiles.get(buyer)!} />}
                <span className="block font-semibold">Order #{id.slice(0, 8)}</span>
                <span className="block text-sm text-muted-foreground">
                  {label} · {new Date(updated * 1000).toLocaleDateString('en-GB')}
                </span>
              </span>
              {amount !== undefined && (
                <span className="text-sm font-medium">{amount.toLocaleString('en-GB')} sats</span>
              )}
              <ChevronRight className="w-4 h-4 shrink-0" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function MyOrders({ account, onClose }: { account: string; onClose: () => void }) {
  const { loadingPhase } = useDMContext();
  const { openMessages } = useMessagesDrawer();
  const shop = account === printOwner();
  const orders = useOrderHistory(account);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto max-sm:max-w-[94vw]">
        <DialogHeader>
          <DialogTitle>My Orders</DialogTitle>
          <DialogDescription>
            {shop
              ? 'Incoming orders from customer messages. Select an order to open the conversation.'
              : 'Orders from your private messages with Robotechy. Select an order to view it in Messages.'}
          </DialogDescription>
        </DialogHeader>
        {loadingPhase !== 'ready' ? (
          <p role="status" className="text-sm">
            Loading order history…
          </p>
        ) : (
          !orders.length && (
            <p className="text-sm">
              {shop ? 'No incoming orders yet.' : 'No orders found for this account yet.'}
            </p>
          )
        )}
        {!!orders.length && (
          <OrderList
            orders={orders}
            showCustomers={shop}
            onSelect={({ id, buyer }) => {
              onClose();
              openMessages(id, shop ? buyer : undefined);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
