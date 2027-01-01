import { uploadEncrypted, fetchEncrypted } from '@/lib/encryptedAttachment';
import type { NostrEvent } from '@nostrify/nostrify';
import { cleanSTL, parseSTL, MAX_BYTES, type Model } from './model';
import type { PrusaSettings } from './prusa';
import { readModel, processModel } from './readModel';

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

export async function downloadModel(event: NostrEvent, settings?: PrusaSettings) {
  const file = settings
    ? await processModel(await fetchEncrypted(event, 'model/stl', MAX_BYTES), settings)
    : cleanSTL(await fetchModel(event));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([file], { type: settings ? 'model/3mf' : 'model/stl' }));
  link.download = settings ? 'design.3mf' : 'design.stl';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
