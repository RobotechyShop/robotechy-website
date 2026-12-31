import type { NostrEvent } from '@nostrify/nostrify';
import { BLOSSOM_ORIGIN } from '@/hooks/useUploadFile';
import { cleanSTL, parseSTL, MAX_BYTES, type Model } from './model';
import { readModel } from './readModel';

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function decode(value: string, length: number) {
  if (value.length !== length * 2 || !/^[a-f0-9]+$/i.test(value))
    throw new Error('Invalid file metadata');
  return Uint8Array.from(value.match(/../g)!, (pair) => parseInt(pair, 16));
}

async function hash(data: ArrayBuffer) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

function checkURL(url: string, digest: string) {
  decode(digest, 32);
  const parsed = new URL(url);
  if (
    parsed.origin !== BLOSSOM_ORIGIN ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !new RegExp('^/' + digest + '(?:\\.[a-z0-9]{1,8})?$').test(parsed.pathname)
  ) {
    throw new Error('Invalid storage URL');
  }
}

export async function uploadModel(model: Model, upload: (file: File) => Promise<string[][]>) {
  const plain = cleanSTL(model);
  // Float32 re-centring or rotation can collapse tiny faces. Check the bytes readers receive.
  parseSTL(plain);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secret, plain);
  const digest = await hash(encrypted);
  const tags = await upload(
    new File([encrypted], 'model.bin', { type: 'application/octet-stream' })
  );
  const url = tags.find(([name]) => name === 'url')?.[1] ?? '';
  checkURL(url, digest);
  return {
    content: url,
    tags: [
      ['file-type', 'model/stl'],
      ['encryption-algorithm', 'aes-gcm'],
      ['decryption-key', hex(key)],
      ['decryption-nonce', hex(iv)],
      ['x', digest],
      ['ox', await hash(plain)],
      ['size', String(encrypted.byteLength)],
    ],
  };
}

// Other clients can send arbitrary kind 15s. Limit the origin, streamed bytes
// and output type, and re-parse and rebuild the geometry before any download.
export async function fetchModel(event: NostrEvent) {
  const tag = (key: string) => event.tags.find(([name]) => name === key)?.[1] ?? '';
  checkURL(event.content, tag('x'));
  const size = Number(tag('size'));
  if (
    !Number.isInteger(size) ||
    size <= 100 ||
    size > MAX_BYTES + 16 ||
    tag('encryption-algorithm') !== 'aes-gcm' ||
    tag('file-type') !== 'model/stl'
  ) {
    throw new Error('Invalid attachment');
  }
  const secret = await crypto.subtle.importKey(
    'raw',
    decode(tag('decryption-key'), 32),
    'AES-GCM',
    false,
    ['decrypt']
  );
  const iv = decode(tag('decryption-nonce'), 12);
  const response = await fetch(event.content, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok || !response.body) throw new Error('Model unavailable');
  const reader = response.body.getReader();
  const data = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw new Error('File exceeds declared size');
    }
    data.set(value, offset);
    offset += value.length;
  }
  if (offset !== size || (await hash(data.buffer)) !== tag('x')) throw new Error('File mismatch');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, secret, data);
  if ((await hash(plain)) !== tag('ox')) throw new Error('Model mismatch');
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
