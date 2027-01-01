import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useNostr } from '@nostrify/react';
import { FolderOpen, Save } from 'lucide-react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePrintProjects } from '@/hooks/usePrintProjects';
import { useUploadFile } from '@/hooks/useUploadFile';
import { shareProject, type Draft, type Project } from '@/lib/print/projects';
import { sharedRow, type SharedPrint } from '@/lib/print/inbox';
import { fetchModel } from '@/lib/print/attachment';
import { printOwner } from '@/lib/print/owner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ProjectList } from './ProjectList';
import { ModelDownload } from './ModelDownload';

interface Props {
  owner: string;
  draft: Draft;
  saved?: Project;
  disabled: boolean;
  saveDisabled: boolean;
  onSaved: (p: Project) => void;
  onOpen: (p: Project) => void;
}
export function PrintProjects({
  owner,
  draft,
  saved,
  disabled,
  saveDisabled,
  onSaved,
  onOpen,
}: Props) {
  const [params, setParams] = useSearchParams();
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { mutateAsync: upload } = useUploadFile({ ephemeral: true });
  const [dialog, setDialog] = useState<'list' | 'save'>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const nextId = useRef('');
  const projects = usePrintProjects(dialog === 'list');
  const rows = projects.data?.folders.get(owner) ?? [];
  useEffect(() => {
    if (params.get('projects') !== 'mine' || !user) return;
    setDialog('list');
    const next = new URLSearchParams(params);
    next.delete('projects');
    setParams(next, { replace: true });
  }, [params, setParams, user]);
  if (!user || !printOwner()) return null;
  const dirty = saved
    ? saved.model !== draft.model ||
      draft.filament !== saved.filament ||
      draft.notes !== saved.notes ||
      draft.infill !== saved.infill
    : !!draft.model || !!draft.notes;
  async function run(fn: () => Promise<void>, message: string) {
    setError('');
    setBusy(true);
    try {
      await fn();
      setDialog(undefined);
    } catch {
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  function save(copy: boolean) {
    if (!user || !name.trim() || busy) return;
    void run(async () => {
      const id = copy || !saved ? nextId.current : saved.id;
      const data = { ...draft, id, name: name.trim() };
      const updated = await shareProject(nostr, user, data, upload);
      nextId.current = '';
      onSaved({ ...data, owner, updated });
      setNotice('Project saved');
    }, 'Could not confirm every copy. Some copies may have arrived. Check your signer and connection, then retry.');
  }
  function open(item: SharedPrint) {
    if (dirty && !window.confirm('Discard unsaved changes and open this project?')) return;
    void run(async () => {
      const model = item.file ? await fetchModel(item.file) : undefined;
      nextId.current = '';
      onOpen({
        model,
        name: item.name,
        filename: model ? 'design.stl' : '',
        notes: item.notes,
        owner,
        id: item.projectId!,
        filament: item.filament!,
        infill: item.infill!,
        updated: item.date * 1000,
      });
      setNotice('');
    }, 'Could not verify or open this project. The stored file may be unavailable.');
  }
  return (
    <>
      {notice && !dirty && (
        <span role="status" className="text-sm text-muted-foreground">
          {notice}
        </span>
      )}
      <Button
        variant="outline"
        disabled={disabled || busy}
        onClick={() => {
          setError('');
          setDialog('list');
        }}
      >
        <FolderOpen /> My Projects
      </Button>
      <Button
        disabled={disabled || busy || saveDisabled || (!draft.model && !draft.notes.trim())}
        onClick={() => {
          nextId.current ||= crypto.randomUUID();
          setName(saved?.name ?? draft.filename.replace(/\.stl$/i, '').slice(0, 80));
          setError('');
          setDialog('save');
        }}
      >
        <Save /> Save project
      </Button>
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open && !busy) setDialog(undefined);
        }}
      >
        <DialogContent className="max-w-2xl max-sm:max-w-[94vw] max-h-[90dvh] overflow-y-auto grid-cols-[minmax(0,1fr)]">
          <DialogHeader>
            <DialogTitle>{dialog === 'save' ? 'Save project' : 'My Projects'}</DialogTitle>
            <DialogDescription>
              {dialog === 'save'
                ? owner === printOwner()
                  ? 'Save a private project to the RobotechyShop account.'
                  : 'Isaac at RobotechyShop can open and download your saved model and see your project name, settings and notes. Saving does not request a print or send a chat message.'
                : 'Open a saved design or choose an earlier version. Saving adds a version. Save as new creates a separate project.'}
            </DialogDescription>
          </DialogHeader>
          {dialog === 'save' ? (
            <>
              <Label htmlFor="project-name">Project name</Label>
              <Input
                id="project-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                disabled={busy}
              />
              <p className="text-sm text-muted-foreground">
                Encrypted files are stored on Blossom and encrypted records on Nostr relays. Older
                copies can remain. Keep a backup of your design.
              </p>
              <div className="flex gap-2 flex-wrap justify-end">
                {saved && (
                  <Button
                    variant="outline"
                    disabled={busy || !name.trim()}
                    onClick={() => save(true)}
                  >
                    Save as new
                  </Button>
                )}
                <Button disabled={busy || !name.trim()} onClick={() => save(false)}>
                  {busy ? 'Saving…' : owner === printOwner() ? 'Save' : 'Save and share with Isaac'}
                </Button>
              </div>
            </>
          ) : (
            <>
              {projects.isFetching ? (
                <p role="status">Checking encrypted projects…</p>
              ) : (
                (projects.isError || projects.data?.partial) && (
                  <p role="status">
                    Some projects could not be checked.{' '}
                    <button className="underline" onClick={() => void projects.refetch()}>
                      Retry
                    </button>
                  </p>
                )
              )}
              <ProjectList
                onOpenVersion={open}
                busy={busy}
                empty={
                  projects.isFetching || projects.isError || projects.data?.partial
                    ? null
                    : 'No saved projects yet.'
                }
                rows={rows.map((item) => ({
                  ...sharedRow(item),
                  actions: (
                    <>
                      {item.file && <ModelDownload event={item.file} project={item} />}
                      <Button size="sm" disabled={busy} onClick={() => open(item)}>
                        Open
                      </Button>
                    </>
                  ),
                }))}
              />
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
