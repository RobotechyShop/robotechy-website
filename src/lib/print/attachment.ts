import { uploadEncrypted, fetchEncrypted } from '@/lib/encryptedAttachment';
import type { NostrEvent } from '@nostrify/nostrify';
import { cleanSTL, parseSTL, MAX_BYTES, type Model } from './model';
import { readModel } from './readModel';

export async function uploadModel(model: Model, upload: (file: File) => Promise<string[][]>) {
  const plain = cleanSTL(model);
  // Float32 re-centring or rotation can collapse tiny faces. Check the bytes readers receive.
  parseSTL(plain);
  return uploadEncrypted(plain, 'model/stl', upload);
}
export async function fetchModel(event: NostrEvent) {
  const plain = await fetchEncrypted(event, 'model/stl', MAX_BYTES);
  return readModel(new File([plain], 'design.stl'));
}

export async function downloadModel(event: NostrEvent) {
  const model = await fetchModel(event);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([cleanSTL(model)], { type: 'model/stl' }));
  link.download = 'design.stl';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
