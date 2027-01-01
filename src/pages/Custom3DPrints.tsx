import { useRef, useState, type FormEvent } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useNostr } from '@nostrify/react';
import {
  Box,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Cylinder,
  FileUp,
  LockKeyhole,
  Move3d,
  RotateCcw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMerchantShippingOptions } from '@/hooks/useMerchantShippingOptions';
import {
  printPostageAuthor,
  postageOptions,
  postageLabel,
  deliveredTotal,
  type Postage,
} from '@/lib/print/postage';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import PrintBed from '@/components/print/PrintBed';
import { CustomerProjects } from '@/components/print/CustomerProjects';
import { printOwner } from '@/lib/print/owner';
import { PrintProjects } from '@/components/print/PrintProjects';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useUploadFile } from '@/hooks/useUploadFile';
import {
  brands,
  defaultFilament,
  estimate,
  filamentName,
  filaments,
  hourly,
  materials,
  setup,
} from '@/lib/print/estimate';
import { BED, rotate, type Model } from '@/lib/print/model';
import { readModel } from '@/lib/print/readModel';
import { infillOptions } from '@/lib/print/estimate';
import type { Project } from '@/lib/print/projects';
import { guestEmail, prepareRequest } from '@/lib/print/request';

export default function Custom3DPrints() {
  useSeoMeta({
    title: 'Custom 3D Prints | Robotechy',
    description:
      'Preview an STL on our Prusa print bed, check the fit and get an estimated price for a custom 3D print.',
  });
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? 'guest';
  // A guest may sign in with a model already on the bed. Leaving a signed-in
  // account must discard even unsaved edits and detach any pending worker results.
  const [workspace, setWorkspace] = useState({ owner, version: 0 });
  if (workspace.owner !== owner) {
    setWorkspace({ owner, version: workspace.version + (workspace.owner === 'guest' ? 0 : 1) });
  }
  return <PrintWorkspace key={workspace.version} />;
}

function PrintWorkspace() {
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? 'guest';
  const [saved, setSaved] = useState<Project>();
  const { nostr } = useNostr();
  const { mutateAsync: upload } = useUploadFile({ ephemeral: true });
  const input = useRef<HTMLInputElement>(null);
  const [model, setModel] = useState<Model>();
  const [filename, setFilename] = useState('');
  const [filament, setFilament] = useState(defaultFilament);
  const { material, brand } = filament;
  const options = filaments.filter((option) => option.brand === brand);
  const [infill, setInfill] = useState(15);
  const [notes, setNotes] = useState('');
  const [email, setEmail] = useState('');
  const [methodId, setMethodId] = useState('');
  const [submittedPostage, setSubmittedPostage] = useState<Postage>();
  const shipping = useMerchantShippingOptions(true, printPostageAuthor());
  const rates = postageOptions(shipping.data ?? []);
  const selected = rates.find((rate) => rate.id === methodId);
  const method = submittedPostage ? submittedPostage.method : selected;
  const [loading, setLoading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [fileError, setFileError] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [pending, setPending] = useState<{ send: () => Promise<void>; sender?: string }>();
  const senderChanged = pending && pending.sender !== user?.pubkey;
  const locked = sending || !!pending || !!sent;
  const quote = model && estimate(model, material, infill);
  const validEmail = guestEmail.safeParse(email).success;
  const ready =
    !loading &&
    !fileError &&
    ((user && !email.trim()) || validEmail) &&
    (quote ? quote.fits : notes.trim().length >= 10);

  function loadProject(project?: Project) {
    setSent('');
    setMethodId('');
    setSubmittedPostage(undefined);
    setSaved(project);
    setFilename(project?.filename ?? '');
    setModel(project?.model);
    setFilament(project?.filament ?? defaultFilament);
    setInfill(project?.infill ?? 15);
    setNotes(project?.notes ?? '');
    setEmail('');
    setError('');
    setFileError('');
  }

  async function selectFile(files: FileList | null) {
    if (!files?.length || locked || loading) return;
    const file = files[0];
    setError('');
    setFileError('');
    if (files.length !== 1) return setFileError('Choose one STL at a time.');
    setLoading(true);
    try {
      setModel(await readModel(file));
      setFilename(file.name);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Unable to read the file.');
    } finally {
      setLoading(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (senderChanged || sending || sent || (!pending && !ready)) return;
    setError('');
    setSending(true);
    let deliver = pending?.send;
    try {
      if (!deliver) {
        const postage = { method };
        setSubmittedPostage(postage);
        deliver = await prepareRequest(
          nostr,
          { user, model, filament, infill, email, notes, postage, name: saved?.name },
          upload
        );
        setPending({ send: deliver, sender: user?.pubkey });
      }
      await deliver();
      setPending(undefined);
      setSent(user ? 'Nostr' : 'email');
      setSaved(undefined);
      setEmail('');
      setNotes('');
    } catch {
      if (!deliver) setSubmittedPostage(undefined);
      setError(
        deliver
          ? 'The relays did not confirm the full request. Retry to send only unconfirmed messages. Discarding and submitting again could send Isaac a duplicate request.'
          : 'Could not prepare the encrypted request. Check your connection and signing permissions, then try again.'
      );
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-neutral-950">
      <Header />
      <main className="mx-auto max-w-7xl px-4 py-7 sm:px-6 lg:px-8 lg:py-10">
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Custom 3D prints</h1>
            <p className="mt-2 text-muted-foreground">
              Save your design or submit it to Isaac for a confirmed price before printing.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 items-start">
            {owner === printOwner() && <CustomerProjects />}
            <PrintProjects
              key={owner}
              owner={owner}
              draft={{ model, filename, filament, infill, notes }}
              saved={saved}
              disabled={sending || !!pending || loading}
              saveDisabled={!!sent || !!fileError}
              onSaved={setSaved}
              onOpen={loadProject}
            />
          </div>
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(360px,1fr)] items-start">
          <section aria-label="Model preview" className="min-w-0">
            <div
              className="rounded-2xl border overflow-hidden bg-card shadow-sm"
              onDragOver={(e) => {
                e.preventDefault();
                if (!locked) setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                void selectFile(e.dataTransfer.files);
              }}
            >
              <div className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <h2 className="truncate font-semibold">{model ? filename : 'Your model'}</h2>
                  <p className="text-xs text-muted-foreground mt-1">
                    {model ? quote?.size : 'Drop one STL here · Up to 15 MB · mm'}
                  </p>
                </div>
                <input
                  ref={input}
                  hidden
                  type="file"
                  accept=".stl"
                  aria-label="Choose STL file"
                  disabled={locked || loading}
                  onChange={(e) => {
                    void selectFile(e.target.files);
                    e.target.value = '';
                  }}
                />
                <Button
                  type="button"
                  className="font-semibold rounded-lg"
                  disabled={locked || loading}
                  onClick={() => input.current?.click()}
                >
                  <FileUp />
                  {loading ? 'Checking…' : model ? 'Replace' : 'Upload STL'}
                </Button>
              </div>
              {fileError && (
                <div
                  role="alert"
                  className="flex justify-between items-center gap-2 px-4 py-2 text-sm bg-red-50 text-red-800"
                >
                  {fileError}
                  <button className="underline" onClick={() => setFileError('')}>
                    Dismiss
                  </button>
                </div>
              )}
              <div className="relative h-[320px] sm:h-[440px] bg-[radial-gradient(ellipse_at_center,#414c55,#1a2027_85%)]">
                <PrintBed model={model} colour={filament.colour} />
                <div className="absolute left-4 top-5 pointer-events-none text-xs font-mono text-slate-200 flex gap-2 items-center">
                  <span className="h-2 w-2 rounded-full bg-orange-400" />
                  PRUSA <span className="hidden sm:inline"> / {BED.join(' × ')} mm</span>
                </div>
                <p className="absolute bottom-4 inset-x-0 text-center text-xs text-slate-300 pointer-events-none">
                  Drag to orbit · Scroll or pinch to zoom
                </p>
                {drag && (
                  <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/75 text-primary font-semibold border-2 border-primary">
                    Drop your STL here
                  </div>
                )}
              </div>
              <div className="p-4 flex gap-2 items-center flex-wrap">
                <span className="text-sm font-medium flex gap-2 items-center mr-auto">
                  <Move3d className="w-4 h-4" />
                  Rotate<span className="hidden sm:inline">model</span>
                </span>
                {['X', 'Y', 'Z'].map((axis, i) => (
                  <Button
                    key={axis}
                    variant="outline"
                    className="px-2 sm:px-4"
                    size="sm"
                    disabled={!model || locked || loading}
                    onClick={() => model && setModel(rotate(model, i))}
                  >
                    {axis} 90°
                  </Button>
                ))}
                {model && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove model"
                    disabled={locked || loading}
                    onClick={() => {
                      setModel(undefined);
                      setFilename('');
                      setSaved(undefined);
                      setFileError('');
                      setError('');
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
              <fieldset disabled={locked} className="mx-4 border-t pb-4">
                <legend className="sr-only">Filament</legend>
                <div className="flex items-center justify-between gap-2 py-3">
                  <span className="text-sm font-medium">Filament</span>
                  <div
                    role="group"
                    aria-label="Filament brand"
                    className="inline-flex rounded-lg bg-muted p-1"
                  >
                    {brands.map((name) => (
                      <button
                        key={name}
                        type="button"
                        aria-pressed={brand === name}
                        className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                        onClick={() => {
                          if (brand === name) return;
                          const next = filaments.find((option) => option.brand === name);
                          if (next) setFilament(next);
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
                <div
                  className={
                    options.length === 5
                      ? 'grid grid-cols-2 gap-2 sm:grid-cols-5'
                      : 'grid grid-cols-2 gap-2 sm:grid-cols-4'
                  }
                >
                  {options.map((option) => (
                    <label
                      key={filamentName(option)}
                      className="relative last:odd:col-span-2 sm:last:odd:col-span-1"
                    >
                      <input
                        className="peer sr-only"
                        type="radio"
                        name="filament"
                        aria-label={filamentName(option)}
                        value={filamentName(option)}
                        checked={filament === option}
                        onChange={() => setFilament(option)}
                      />
                      <span className="flex h-full cursor-pointer items-center gap-2 rounded-lg border p-2 pr-5 text-xs font-medium hover:bg-muted peer-checked:border-robotechy-green-dark peer-checked:bg-robotechy-green/10 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:cursor-default sm:flex-col sm:pr-2 sm:text-center">
                        <span
                          aria-hidden="true"
                          className="h-7 w-7 shrink-0 rounded-full border border-black/20 dark:border-white/30"
                          style={{ backgroundColor: option.colour }}
                        />
                        <span>
                          {option.name}
                          <span className="block mt-0.5 text-muted-foreground">
                            {option.material}
                          </span>
                        </span>
                      </span>
                      {filament === option && (
                        <Check
                          aria-hidden="true"
                          className="pointer-events-none absolute right-1 top-1 h-4 w-4 text-robotechy-green-dark dark:text-robotechy-green"
                        />
                      )}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            <p className="flex gap-2 mt-4 text-sm text-muted-foreground">
              <LockKeyhole className="shrink-0 h-4 w-4 mt-0.5" />
              {user
                ? 'Saved projects are encrypted for you and RobotechyShop. Submit separately to request a quote.'
                : 'Sign in to save projects. Closing this page clears your unsaved design.'}
            </p>
          </section>
          <form
            className="rounded-2xl border bg-card shadow-sm p-5 sm:p-6 space-y-5"
            onSubmit={submit}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-semibold">Print estimate</h2>
              <span className="text-2xl font-bold tabular-nums">
                {quote?.fits ? quote.price : '—'}
              </span>
            </div>
            <fieldset disabled={locked} className="grid grid-cols-[1fr_6rem] items-center gap-4">
              <div aria-live="polite" className="text-sm">
                <p className="font-medium">
                  {brand} {material}
                </p>
                <p className="mt-1 text-muted-foreground">{filament.name}</p>
              </div>
              <label className="text-sm font-medium">
                Infill
                <select
                  className="block mt-2 rounded-lg border bg-background h-10 w-full px-2"
                  value={infill}
                  onChange={(e) => setInfill(Number(e.target.value))}
                >
                  {infillOptions.map((n) => (
                    <option value={n} key={n}>
                      {n}%
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <div aria-live="polite" className="rounded-xl bg-muted/70 divide-y px-4 text-sm">
              {[
                {
                  Icon: Box,
                  label: 'Bed fit',
                  value: quote ? (quote.fits ? 'Fits the bed' : 'Too large') : 'Awaiting model',
                },
                { Icon: Cylinder, label: 'Filament', value: quote?.fits ? quote.filament : '—' },
                { Icon: Clock3, label: 'Print time', value: quote?.fits ? quote.time : '—' },
              ].map(({ Icon, label, value }, i) => (
                <div key={label} className="flex items-center gap-2 py-3">
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  {label}
                  <span className="ml-auto font-semibold flex items-center gap-1.5">
                    {i === 0 &&
                      quote &&
                      (quote.fits ? (
                        <CheckCircle2 size={16} className="text-green-600" />
                      ) : (
                        <CircleAlert size={16} className="text-red-600" />
                      ))}
                    {value}
                  </span>
                </div>
              ))}
            </div>
            {quote && !quote.fits && (
              <p role="alert" className="text-red-700 dark:text-red-300 text-sm">
                Exceeds{' '}
                {BED.map((max, i) => (model!.dimensions[i] > max ? 'XYZ'[i] : null))
                  .filter(Boolean)
                  .join(', ')}
                . Rotate the model or resize it to fit {BED.join(' × ')} mm.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              For one print at 0.2 mm layer height. Isaac checks the slice, supports and delivery
              before confirming.
            </p>
            <div className="border-t pt-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="print-postage">Postage (optional)</Label>
                  {!locked && method && (
                    <button
                      type="button"
                      aria-label="Clear postage"
                      className="text-sm underline underline-offset-4"
                      onClick={() => setMethodId('')}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {locked ? (
                  <p className="text-sm">
                    {method ? postageLabel(method) : 'Isaac will confirm postage.'}
                  </p>
                ) : rates.length ? (
                  <>
                    <Select value={selected?.id ?? ''} onValueChange={setMethodId}>
                      <SelectTrigger id="print-postage">
                        <SelectValue placeholder="Select postage" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {rates.map((rate) => (
                          <SelectItem key={rate.id} value={rate.id}>
                            {postageLabel(rate)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {selected?.description && (
                      <p className="text-sm text-muted-foreground">{selected.description}</p>
                    )}
                  </>
                ) : (
                  <p role="status" className="text-sm text-muted-foreground">
                    {shipping.isLoading
                      ? 'Checking postage…'
                      : 'Postage options are unavailable. Isaac will confirm the cost.'}
                  </p>
                )}
              </div>
              {method && quote?.fits && (
                <div
                  aria-live="polite"
                  className="flex items-center justify-between gap-2 font-semibold"
                >
                  <span>Estimated total with postage</span>
                  <span className="text-right tabular-nums">{deliveredTotal(quote, method)}</span>
                </div>
              )}
            </div>
            {sent ? (
              <div role="status" className="border-t pt-5 space-y-3">
                <h3 className="font-semibold flex gap-2">
                  <CheckCircle2 className="text-green-600" />
                  Request sent
                </h3>
                <p className="text-sm">Isaac can reply by {sent} to confirm the price.</p>
                <Button type="button" variant="outline" onClick={() => loadProject()}>
                  <RotateCcw />
                  New request
                </Button>
              </div>
            ) : (
              <>
                <fieldset disabled={locked} className="space-y-4 border-t pt-4">
                  <div className="space-y-2">
                    <Label htmlFor="email">
                      {user ? 'Email for replies (optional)' : 'Guest email for replies'}
                    </Label>
                    <Input
                      id="email"
                      type="email"
                      required={!user}
                      autoComplete="email"
                      placeholder="you@example.com"
                      maxLength={254}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                    {user && (
                      <p className="text-xs text-muted-foreground">
                        Isaac can use this if a Nostr reply doesn’t reach you. Only included when
                        you submit.
                      </p>
                    )}
                    {email && !validEmail && (
                      <p className="text-xs text-red-600">Enter a valid email address.</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="notes">
                      {model ? 'Notes for Isaac (optional)' : 'Notes or design link'}
                    </Label>
                    <Textarea
                      rows={2}
                      className="min-h-[64px]"
                      id="notes"
                      value={notes}
                      maxLength={1500}
                      required={!model}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder={
                        model
                          ? 'Any special requirements?'
                          : 'No STL? Describe your design or paste a link for a manual quote.'
                      }
                    />
                  </div>
                  {!model && notes && notes.trim().length < 10 && (
                    <p className="text-xs text-muted-foreground">
                      Add at least 10 characters for a manual quote.
                    </p>
                  )}
                </fieldset>
                {error && (
                  <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                    {senderChanged
                      ? 'Return to the original account to retry this request.'
                      : error}
                  </p>
                )}
                {pending && !sending && (
                  <button
                    type="button"
                    className="text-sm underline"
                    onClick={() => {
                      setPending(undefined);
                      setSubmittedPostage(undefined);
                      setError('');
                    }}
                  >
                    Discard unsent messages
                  </button>
                )}
                <div className="space-y-2">
                  <Button
                    className="w-full h-11 rounded-lg font-semibold disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                    disabled={senderChanged || sending || (!pending && !ready)}
                  >
                    <Send />
                    {sending
                      ? 'Sending…'
                      : pending
                        ? 'Retry delivery'
                        : model
                          ? 'Submit print request to Isaac'
                          : 'Request a quote'}
                  </Button>
                  <p className="text-xs text-center text-muted-foreground">
                    Encrypted via NIP-17 ·{' '}
                    {user ? 'Sent from your Nostr account' : 'Sent as a guest'}
                  </p>
                </div>
              </>
            )}
          </form>
        </div>
        <details className="mt-6 border-t pt-4 text-sm text-muted-foreground">
          <summary className="cursor-pointer text-foreground font-medium">
            Estimate details and printer specifications
          </summary>
          <p className="mt-3">
            The estimate uses model volume, surface area and infill. It includes £{setup} setup, £
            {hourly.toFixed(2)} per print hour and {Math.round(materials[material].perGram * 100)}p
            per gram of {material}. Supports, finishing and delivery are extra. The fit check
            compares dimensions only. Isaac will check printability in a slicer.
          </p>
          <p className="mt-2">
            Prusa · {BED.join(' × ')} mm · 0.4 mm standard nozzle · 1.75 mm filament · 0.05–0.35 mm
            layers.
          </p>
          <p className="mt-2">
            Preview colours are approximate. Prusa PETG Neon Green is translucent in print. Carbon
            Fiber Black uses the standard PETG rate for this estimate.
          </p>
        </details>
      </main>
      <Footer />
    </div>
  );
}
