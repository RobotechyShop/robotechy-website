import { printAttachment } from '@/lib/print/preview';
import { useState } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { filamentName } from '@/lib/print/estimate';
import type { SharedPrint } from '@/lib/print/inbox';

type Format = 'STL' | '3MF';

export function ModelDownload({
  event,
  project,
}: {
  event: NostrEvent;
  project?: Pick<SharedPrint, 'filament' | 'infill'>;
}) {
  const [busy, setBusy] = useState<Format>();
  const [failed, setFailed] = useState(false);
  const attachment = printAttachment(event);
  const source = attachment ?? project;
  const settings =
    source?.filament && source.infill !== undefined
      ? { filament: filamentName(source.filament), infill: source.infill }
      : undefined;
  async function download(format: Format) {
    if (busy || (!settings && format === '3MF')) return;
    setBusy(format);
    setFailed(false);
    try {
      const { downloadModel } = await import('@/lib/print/attachment');
      await downloadModel(event, format === '3MF' ? settings : undefined);
    } catch {
      setFailed(true);
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="min-w-0 space-y-1">
      {attachment?.preview && (
        <img
          className="mb-2 rounded-lg w-full max-w-64"
          width={256}
          height={192}
          src={attachment.preview}
          alt="Submitted 3D model preview"
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!!busy}
          onClick={() => download('STL')}
        >
          <Download />
          {busy === 'STL' ? 'Checking STL…' : 'Download STL'}
        </Button>
        {settings && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!!busy}
            onClick={() => download('3MF')}
          >
            <Download />
            {busy === '3MF' ? 'Building 3MF…' : 'Download 3MF'}
          </Button>
        )}
      </div>
      {settings && (
        <p className="max-w-64 text-xs text-muted-foreground">
          Open the 3MF as a PrusaSlicer project. Check printer and filament profiles before slicing.
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs mt-1">
          Could not retrieve or validate this design.
        </p>
      )}
    </div>
  );
}
