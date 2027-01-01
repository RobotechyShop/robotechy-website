import type { NostrEvent } from '@nostrify/nostrify';
import { filamentName, filaments, infillOptions } from './estimate';

// Only inline, bounded baseline JPEGs from the encrypted model message.
// Never resolve a sender-provided image URL or hand a large frame to the decoder.
export function previewUri(value?: string) {
  if (
    !value ||
    value.length > 16384 ||
    value.length % 4 ||
    !/^\/9j[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    return;
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return;
  for (let i = 2; i + 10 < bytes.length && bytes[i] === 255;) {
    const marker = bytes[i + 1];
    const size = bytes[i + 2] * 256 + bytes[i + 3];
    if (size < 2 || i + size + 2 > bytes.length) return;
    if (marker === 192) {
      if (
        size !== 17 ||
        bytes[i + 4] !== 8 ||
        bytes[i + 5] !== 0 ||
        bytes[i + 6] !== 192 ||
        bytes[i + 7] !== 1 ||
        bytes[i + 8] !== 0 ||
        bytes[i + 9] !== 3
      )
        return;
      return 'data:image/jpeg;base64,' + value;
    }
    // JFIF, quantisation and Huffman tables only.
    if (marker !== 224 && marker !== 219 && marker !== 196) return;
    i += size + 2;
  }
}

export function printAttachment(event: Pick<NostrEvent, 'tags' | 'kind'>) {
  if (event.kind !== 15 || !event.tags) return;
  const tag = (name: string) => {
    const fields = event.tags.filter(([key]) => key === name);
    return fields.length === 1 ? fields[0][1] : undefined;
  };
  if (tag('file-type') !== 'model/stl' || tag('t') !== 'robotechy-print-model') return;
  const filament = filaments.find((f) => filamentName(f) === tag('filament'));
  const infill = infillOptions.find((i) => String(i) === tag('infill'));
  return {
    preview: previewUri(tag('preview')),
    ...(filament && infill !== undefined ? { filament, infill } : {}),
  };
}
