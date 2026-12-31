import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { CustomerIdentity } from '@/components/customers/CustomerIdentity';
import { customerSearchText, type CustomerProfile } from '@/hooks/useCustomers';
import type { SharedPrint } from '@/lib/print/inbox';

interface ProjectRow {
  id: string;
  name: string;
  updated: number;
  type: SharedPrint['type'];
  description: string;
  notes?: string;
  customer?: CustomerProfile;
  actions: ReactNode;
}

export function ProjectList({ rows, empty }: { rows: ProjectRow[]; empty: ReactNode }) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [customer, setCustomer] = useState('');
  const customers = new Map<string, CustomerProfile>();
  for (const row of rows) if (row.customer) customers.set(row.customer.pubkey, row.customer);
  const types = [...new Set(rows.map((row) => row.type))];
  const term = query.trim().toLowerCase();
  const results = rows
    .filter(
      (row) =>
        (!type || row.type === type) &&
        (!customer || row.customer?.pubkey === customer) &&
        (!term ||
          [row.name, row.description, row.notes, row.customer && customerSearchText(row.customer)]
            .join(' ')
            .toLowerCase()
            .includes(term))
    )
    .sort((a, b) => b.updated - a.updated);
  if (!rows.length)
    return (
      <div role="status" className="text-sm text-muted-foreground">
        {empty}
      </div>
    );
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[min(100%,14rem)]">
          <Search size={16} className="absolute left-3 top-3 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search projects"
            className="pl-9"
            value={query}
            placeholder={customers.size ? 'Search projects or customers' : 'Search projects'}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {customers.size > 0 && (
          <select
            aria-label="Filter by customer"
            value={customer}
            onChange={(e) => setCustomer(e.target.value)}
            className="h-10 min-w-0 max-w-full flex-1 rounded-md border bg-background px-2 text-sm sm:max-w-48"
          >
            <option value="">All customers</option>
            {[...customers.values()]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((c) => (
                <option key={c.pubkey} value={c.pubkey}>
                  {c.name} · {c.guest || c.npub.slice(-6)}
                </option>
              ))}
          </select>
        )}
        {(types.length > 1 || type) && (
          <select
            aria-label="Filter by project type"
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="h-10 max-w-full rounded-md border bg-background px-2 text-sm"
          >
            <option value="">All types</option>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        )}
      </div>
      {(term || type || customer) && (
        <div className="flex justify-between text-sm">
          <span role="status">
            {results.length} of {rows.length} shown
          </span>
          <button
            type="button"
            className="underline"
            onClick={() => {
              setQuery('');
              setType('');
              setCustomer('');
            }}
          >
            Clear filters
          </button>
        </div>
      )}
      {!results.length && <p className="text-sm text-muted-foreground">No matching projects.</p>}
      <ul aria-label="Projects" className="divide-y border-t">
        {results.map((row) => (
          <li
            key={row.id}
            className="grid min-w-0 gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold break-words min-w-0">{row.name}</h3>
                <Badge
                  variant="secondary"
                  className={
                    row.type === 'Print request'
                      ? 'bg-robotechy-green/20 text-foreground'
                      : 'text-foreground'
                  }
                >
                  {row.type}
                </Badge>
              </div>
              <p className="text-sm">{row.description}</p>
              <p className="text-xs text-muted-foreground">
                {new Date(row.updated).toLocaleString('en-GB', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </p>
              {row.customer && (
                <Link
                  className="block pt-1 hover:underline"
                  to={'/my-customers#' + row.customer.pubkey}
                >
                  <CustomerIdentity customer={row.customer} />
                </Link>
              )}
              {row.notes &&
                (row.type === 'Print request' || row.notes.length > 130 ? (
                  <details className="text-sm pt-1">
                    <summary className="cursor-pointer font-medium">
                      {row.type === 'Print request' ? 'Request details' : 'Notes'}
                    </summary>
                    <p className="whitespace-pre-wrap break-words mt-2">{row.notes}</p>
                  </details>
                ) : (
                  <p className="text-sm whitespace-pre-wrap break-words">{row.notes}</p>
                ))}
            </div>
            <div className="flex flex-wrap gap-2 items-center sm:justify-end">{row.actions}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
