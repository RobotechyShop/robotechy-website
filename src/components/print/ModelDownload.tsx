import { useState } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function ModelDownload({ event }: { event: NostrEvent }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const { downloadModel } = await import('@/lib/print/attachment');
      await downloadModel(event);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Button variant="outline" size="sm" disabled={busy} onClick={download}>
        <Download />
        {busy ? 'Checking STL…' : 'Download STL'}
      </Button>
      {failed && (
        <p role="alert" className="text-xs mt-1">
          Could not retrieve or validate this design.
        </p>
      )}
    </div>
  );
}
