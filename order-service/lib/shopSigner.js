import { readFileSync } from 'node:fs';
import { getPublicKey, nip19 } from 'nostr-tools';
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46';

export class SignerTimeout extends Error {
  code = 'SIGNER_TIMEOUT';
}

export const ORDER_PERMISSIONS = 'nip44_encrypt,nip44_decrypt,sign_event:13';

// A timed-out RPC may still complete. Ignore its late result.
export async function deadline(request, ms = 30000) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new SignerTimeout('Signer timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function connectShopSigner({
  npub,
  clientKey,
  bunker,
  create = (key, pointer) => BunkerSigner.fromBunker(key, pointer, { onauth: () => {} }),
}) {
  const shop = nip19.decode(npub);
  if (shop.type !== 'npub' || !/^[a-f0-9]{64}$/.test(clientKey))
    throw new Error('Invalid identity');
  const key = Buffer.from(clientKey, 'hex');
  if (getPublicKey(key) === shop.data) throw new Error('Use a dedicated client key');
  // URI must be pre-provisioned. Never resolve a signer via an external directory.
  if (!/^bunker:\/\/[a-f0-9]{64}\?/.test(bunker)) throw new Error('Expected bunker URI');
  const pointer = await parseBunkerInput(bunker);
  if (!pointer?.relays.length || pointer.relays.some((r) => new URL(r).protocol !== 'wss:')) {
    throw new Error('Expected secure signer relays');
  }
  const signer = create(key, pointer);
  try {
    // Pair once with the secret. On restart the persistent client key identifies
    // the already approved worker, without reusing a one-time pairing secret.
    if (pointer.secret) {
      const ack = await deadline(
        signer.sendRequest('connect', [
          pointer.pubkey,
          pointer.secret,
          ORDER_PERMISSIONS,
          JSON.stringify({ name: 'Robotechy orders' }),
        ])
      );
      if (ack !== 'ack' && ack !== pointer.secret)
        throw Object.assign(new Error('Pairing refused'), { code: 'PAIRING_REFUSED' });
    }
    if ((await deadline(signer.getPublicKey())) !== shop.data)
      throw Object.assign(new Error('Wrong merchant'), { code: 'WRONG_MERCHANT' });
    return signer;
  } catch (error) {
    await signer.close().catch(() => {});
    throw Object.assign(new Error('Shop signer unavailable or identity mismatch'), {
      code: error?.code || 'SIGNER_FAILURE',
    });
  }
}

export function loadShopSigner(env = process.env) {
  if (env.MERCHANT_NSEC) throw new Error('Local merchant keys are not supported');
  return connectShopSigner({
    npub: env.MERCHANT_NPUB,
    clientKey: readFileSync(env.NOSTR_CLIENT_KEY_FILE || '/run/secrets/client_key', 'utf8').trim(),
    bunker: readFileSync(env.NOSTR_BUNKER_FILE || '/run/secrets/bunker_uri', 'utf8').trim(),
  });
}
