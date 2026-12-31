import type { NostrEvent } from '@nostrify/nostrify';
import { fetchEncrypted, uploadEncrypted } from './encryptedAttachment';

const maxBytes = 10 * 1024 * 1024;
const invalid = 'Choose a JPEG or PNG image up to 10 MB and 24 megapixels.';

// Check dimensions before handing untrusted data to the decoder. Limit JPEG
// input to normal baseline/progressive frames. Never accept SVG or HTML.
export function checkImage(data: ArrayBuffer, type: string) {
  if (data.byteLength < 24 || data.byteLength > maxBytes) throw Error(invalid);
  const view = new DataView(data);
  const dimensions = (w: number, h: number) => {
    if (!w || !h || w * h > 24_000_000 || Math.max(w, h) > 12000) throw Error(invalid);
  };
  if (
    type === 'image/png' &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  )
    return dimensions(view.getUint32(16), view.getUint32(20));
  if (type === 'image/jpeg' && view.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < data.byteLength && view.getUint8(i) === 255) {
      const marker = view.getUint8(i + 1);
      if (marker === 255) {
        i++;
        continue;
      }
      const length = view.getUint16(i + 2);
      if (length < 2 || i + length + 2 > data.byteLength || marker === 0xda) break;
      if ((marker === 0xc0 || marker === 0xc2) && length >= 8)
        return dimensions(view.getUint16(i + 7), view.getUint16(i + 5));
      i += 2 + length;
    }
  }
  throw Error(invalid);
}

export async function uploadChatImage(file: File, upload: (file: File) => Promise<string[][]>) {
  if (file.size > maxBytes) throw Error(invalid);
  checkImage(await file.arrayBuffer(), file.type);
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error(invalid);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Re-encode pixels only. The original filename, EXIF and GPS never leave this device.
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error(invalid))), 'image/jpeg', 0.88)
    );
    const bytes = await jpeg.arrayBuffer();
    checkImage(bytes, 'image/jpeg');
    return uploadEncrypted(bytes, 'image/jpeg', upload);
  } finally {
    bitmap.close();
  }
}
export async function openChatImage(event: NostrEvent) {
  const data = await fetchEncrypted(event, 'image/jpeg', maxBytes);
  checkImage(data, 'image/jpeg');
  return new Blob([data], { type: 'image/jpeg' });
}
