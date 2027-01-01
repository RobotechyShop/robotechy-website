import { useEffect, useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Search } from 'lucide-react';
import { Header } from '@/components/Header';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CustomerIdentity } from '@/components/customers/CustomerIdentity';
import { ShopProjectList } from '@/components/print/CustomerProjects';
import { OrderList } from '@/components/messages/MyOrders';
import { DMChatArea } from '@/components/dm/DMChatArea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { customerSearchText, useShopCustomers, type Customer } from '@/hooks/useCustomers';
import { printOwner } from '@/lib/print/owner';

function Profile({ customer }: { customer: Customer }) {
  const { projects, orders, metadata } = customer;
  const [tab, setTab] = useState(
    projects.length ? 'projects' : orders.length ? 'orders' : 'messages'
  );
  const [focus, setFocus] = useState<string>();
  return (
    <>
      <div className="space-y-3">
        <CustomerIdentity customer={customer} large />
        {metadata?.about && (
          <p className="whitespace-pre-wrap break-words text-sm">{metadata.about}</p>
        )}
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full grid grid-cols-3">
          <TabsTrigger value="projects">Projects ({projects.length})</TabsTrigger>
          <TabsTrigger value="orders">Orders ({orders.length})</TabsTrigger>
          <TabsTrigger value="messages">Messages</TabsTrigger>
        </TabsList>
        <TabsContent value="projects" className="rounded-xl bg-card border p-4 sm:p-6">
          <ShopProjectList customers={[customer]} individual />
        </TabsContent>
        <TabsContent value="orders" className="rounded-xl bg-card border p-4">
          {orders.length ? (
            <OrderList
              orders={orders}
              onSelect={(order) => {
                setFocus(order.id);
                setTab('messages');
              }}
            />
          ) : (
            'No orders yet.'
          )}
        </TabsContent>
        <TabsContent
          value="messages"
          className="rounded-xl bg-card border h-[60dvh] min-h-96 overflow-hidden"
        >
          <DMChatArea
            pubkey={customer.pubkey}
            hideHeader
            guestEmail={customer.guest}
            highlightOrderId={focus}
            className="h-full"
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

const filters: Record<string, (customer: Customer) => boolean> = {
  'All customers': () => true,
  'With projects': (c) => !!c.projects.length,
  'With orders': (c) => !!c.orders.length,
  'Print requests': (c) => c.projects.some((p) => p.type === 'Print request'),
  Guests: (c) => !!c.guest,
};

function Directory() {
  const { customers, loading, incomplete } = useShopCustomers();
  const { hash } = useLocation();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All customers');
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [hash]);
  if (hash) {
    const customer = customers.find((c) => c.pubkey === hash.slice(1));
    return (
      <>
        <Link
          to="/my-customers"
          className="inline-flex gap-2 items-center text-sm font-medium hover:underline"
        >
          <ArrowLeft size={16} />
          My Customers
        </Link>
        {customer ? (
          <Profile key={customer.pubkey} customer={customer} />
        ) : (
          <p role="status">{loading ? 'Loading customer…' : 'Customer unavailable.'}</p>
        )}
      </>
    );
  }
  const term = query.trim().toLowerCase();
  const results = customers
    .filter(
      (c) =>
        filters[filter](c) &&
        (!term ||
          [customerSearchText(c), ...c.projects.map((p) => p.name), ...c.orders.map((o) => o.id)]
            .join(' ')
            .toLowerCase()
            .includes(term))
    )
    .sort((a, b) => b.lastActivity - a.lastActivity);
  return (
    <>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">My Customers</h1>
        <p className="mt-2 text-muted-foreground">
          Open a customer to view shared projects, orders and messages.
          {incomplete && (
            <span role="status" className="block">
              Some project records could not be checked. Reload to retry.
            </span>
          )}
        </p>
      </div>
      <div className="rounded-xl border bg-card shadow-sm">
        <div className="flex flex-col sm:flex-row gap-3 p-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-3 text-muted-foreground" size={16} />
            <Input
              type="search"
              aria-label="Search customers"
              placeholder="Search by name, npub, email, project or order"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filter customers"
            className="h-10 px-3 rounded-md bg-background border text-sm"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {Object.keys(filters).map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
        </div>
        <ul className="divide-y border-t">
          {results.map((c) => (
            <li key={c.pubkey}>
              <Link
                to={'/my-customers#' + c.pubkey}
                className="grid items-center grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-5 gap-y-2 p-4 sm:p-5 hover:bg-muted"
              >
                <CustomerIdentity customer={c} />
                <span className="text-sm col-start-1 sm:col-start-auto">
                  {c.projects.length} project{c.projects.length !== 1 && 's'} · {c.orders.length}{' '}
                  order{c.orders.length !== 1 && 's'}
                </span>
                <span className="text-xs text-muted-foreground sm:text-right sm:w-28">
                  {new Date(c.lastActivity * 1000).toLocaleDateString('en-GB', {
                    dateStyle: 'medium',
                  })}
                </span>
                <ChevronRight
                  size={18}
                  className="text-muted-foreground row-start-1 col-start-2 sm:col-auto sm:row-auto"
                />
              </Link>
            </li>
          ))}
        </ul>
        {!results.length && (
          <p role="status" className="p-6 text-sm">
            {loading
              ? 'Loading customers…'
              : customers.length
                ? 'No matching customers.'
                : 'No customers yet.'}
          </p>
        )}
      </div>
    </>
  );
}

export default function MyCustomers() {
  useSeoMeta({ title: 'My Customers | Robotechy', robots: 'noindex,nofollow' });
  const { user } = useCurrentUser();
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-neutral-950">
      <Header />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 space-y-6">
        {user && user.pubkey === printOwner() ? (
          <Directory key={user.pubkey} />
        ) : (
          <p>Sign in as RobotechyShop to view customers.</p>
        )}
      </main>
    </div>
  );
}
