import { useState } from 'react';
import { useNostr } from '@nostrify/react';
import { FolderOpen, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useShopCustomers, type Customer } from '@/hooks/useCustomers';
import { CustomerIdentity } from '@/components/customers/CustomerIdentity';
import { ProjectList } from './ProjectList';
import { useUploadFile } from '@/hooks/useUploadFile';
import { defaultFilament, filamentName, filaments } from '@/lib/print/estimate';
import { sharedRow, type SharedPrint } from '@/lib/print/inbox';
import { printOwner } from '@/lib/print/owner';
import { infillOptions } from '@/lib/print/estimate';
import { readModel } from '@/lib/print/readModel';
import { shareProject } from '@/lib/print/projects';
import { useQueryClient } from '@tanstack/react-query';
import { ModelDownload } from './ModelDownload';

function SendProject({
  customer,
  latest,
  revision,
}: {
  customer: string;
  latest?: SharedPrint;
  revision?: SharedPrint;
}) {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { mutateAsync: upload } = useUploadFile({ ephemeral: true });
  const client = useQueryClient();
  const [file, setFile] = useState<File>();
  const [projectId, setProjectId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(revision?.name ?? '');
  const [notes, setNotes] = useState('');
  const [filament, setFilament] = useState(latest?.filament ?? defaultFilament);
  const [infill, setInfill] = useState(latest?.infill ?? 15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  return (
    <form
      className="text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!user || user.pubkey !== printOwner() || !file || !name.trim() || busy) return;
        const form = event.currentTarget;
        setError('');
        setSent('');
        setBusy(true);
        let validated = false;
        try {
          const model = await readModel(file);
          validated = true;
          await shareProject(
            nostr,
            user,
            {
              id: revision?.projectId ?? projectId,
              name: name.trim(),
              filename: file.name,
              model,
              filament,
              infill,
              notes,
            },
            upload,
            customer
          );
          void client.invalidateQueries({ queryKey: ['print-projects', user.pubkey] });
          setSent(name.trim());
          form.reset();
          setFile(undefined);
          setName(revision?.name ?? '');
          setNotes('');
        } catch (err) {
          setError(
            err instanceof Error && !validated
              ? err.message
              : 'Could not send. Check the STL, connection and signer, then try again.'
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy} className="grid gap-3">
        <label>
          STL file · up to 15 MB
          <Input
            type="file"
            required
            accept=".stl"
            onChange={(e) => {
              const next = e.target.files?.[0];
              setFile(next);
              if (!revision) setProjectId(crypto.randomUUID());
              setSent('');
              setError('');
              if (!revision) setName(next?.name.replace(/\.stl$/i, '').slice(0, 80) ?? '');
            }}
          />
        </label>
        <label>
          Project name
          <Input required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="flex gap-3 flex-wrap">
          <label>
            Filament
            <select
              className="block max-w-full bg-background border rounded-md p-2"
              value={filamentName(filament)}
              onChange={(e) => setFilament(filaments[e.target.selectedIndex])}
            >
              {filaments.map((f) => (
                <option key={filamentName(f)}>{filamentName(f)}</option>
              ))}
            </select>
          </label>
          <label>
            Infill
            <select
              className="block max-w-full bg-background border rounded-md p-2"
              value={infill}
              onChange={(e) => setInfill(Number(e.target.value))}
            >
              {infillOptions.map((n) => (
                <option key={n} value={n}>
                  {n}%
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Notes for the customer
          <Textarea maxLength={1500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <p className="text-muted-foreground">
          {revision
            ? 'Adds an encrypted version to this project in My Projects. The original stays in version history.'
            : 'Sends a new encrypted project to this customer’s My Projects.'}
        </p>
        <Button disabled={!file || !name.trim()}>
          <Send />
          {busy
            ? 'Checking and sending…'
            : revision
              ? 'Send revision to customer'
              : 'Send project to customer'}
        </Button>
      </fieldset>
      {error && (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      )}
      {sent && (
        <p role="status" className="mt-2">
          Sent “{sent}” to this customer.
        </p>
      )}
    </form>
  );
}

function SendDialog({ customer, project }: { customer: Customer; project?: SharedPrint }) {
  if (customer.guest) return null;
  const revision = project?.projectId ? project : undefined;
  const defaults = project?.filament ? project : customer.projects.find((item) => item.filament);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant={project ? 'outline' : 'default'}>
          <Send />
          {revision ? 'Upload revision' : 'Send new project'}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-sm:max-w-[94vw] max-h-[90dvh] overflow-y-auto grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{revision ? 'Upload revision' : 'Send new project'}</DialogTitle>
          <DialogDescription className="break-words">
            {revision
              ? `Check the customer and project before revising “${revision.name}”.`
              : 'Check the recipient before sending a new project.'}
          </DialogDescription>
        </DialogHeader>
        <CustomerIdentity customer={customer} />
        <SendProject customer={customer.pubkey} latest={defaults} revision={revision} />
      </DialogContent>
    </Dialog>
  );
}

export function ShopProjectList({
  customers,
  individual = false,
  loading = false,
}: {
  customers: Customer[];
  individual?: boolean;
  loading?: boolean;
}) {
  return (
    <>
      {individual && customers[0] && !customers[0].guest && (
        <div className="flex justify-end mb-3">
          <SendDialog customer={customers[0]} />
        </div>
      )}
      <ProjectList
        empty={loading ? 'Loading shared projects…' : 'No shared projects yet.'}
        rows={customers.flatMap((customer) =>
          customer.projects.map((item) => ({
            ...sharedRow(item),
            customer: individual ? undefined : customer,
            actions: (
              <>
                {item.file && <ModelDownload event={item.file} project={item} />}
                {(!individual || item.projectId) && (
                  <SendDialog customer={customer} project={item} />
                )}
              </>
            ),
          }))
        )}
      />
    </>
  );
}

function AllProjects() {
  const { customers, loading, incomplete } = useShopCustomers();
  return (
    <>
      {incomplete && <p role="status">Some projects could not be checked. Reopen to retry.</p>}
      <ShopProjectList customers={customers} loading={loading} />
    </>
  );
}

export function CustomerProjects() {
  const { user } = useCurrentUser();
  const [open, setOpen] = useState(false);
  if (!user || user.pubkey !== printOwner()) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FolderOpen /> Customer projects
      </Button>
      <DialogContent className="max-w-3xl max-sm:max-w-[94vw] max-h-[90dvh] overflow-y-auto grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>Customer projects</DialogTitle>
          <DialogDescription>
            Review versions and upload revisions. Only a print request asks for a quote.
          </DialogDescription>
        </DialogHeader>
        <AllProjects />
      </DialogContent>
    </Dialog>
  );
}
