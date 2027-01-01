import { useEffect, useState } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { openChatImage } from '@/lib/chatImage';

export function ChatImage({ event }: { event: NostrEvent }) {
  const [blob, setBlob] = useState<Blob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  const caption = event.tags.find(([k]) => k === 'alt')?.[1];
  return (
    <div className="space-y-2 text-sm">
      {url ? (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img
            className="rounded max-h-72 object-contain"
            src={url}
            alt={caption || 'Shared photograph'}
          />
        </a>
      ) : (
        <button
          type="button"
          className="underline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(false);
            try {
              setBlob(await openChatImage(event));
            } catch {
              setError(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Checking image…' : 'View encrypted image'}
        </button>
      )}
      {error && <p role="alert">Could not verify this image.</p>}
      {caption && <p className="whitespace-pre-wrap break-words">{caption}</p>}
    </div>
  );
}
