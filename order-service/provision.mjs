// Run only on the trusted operator workstation. Never ship this to the worker.
import { spawnSync } from 'node:child_process';
import { generateSecretKey } from 'nostr-tools';
import { connectShopSigner, deadline } from './lib/shopSigner.js';

const [mode, vault] = process.argv.slice(2);
const clientTitle = 'Robotechy order processor client';
const signerTitle = 'Robotechy order processor bunker';

function pass(args, input) {
  const result = spawnSync('pass-cli', args, {
    input,
    encoding: 'utf8',
    timeout: 20000,
    stdio: 'pipe',
  });
  if (result.status !== 0) throw new Error('Pass request failed');
  return result.stdout.trim();
}

async function run() {
  if (!vault || !['create-client', 'pair', 'export-runtime'].includes(mode)) throw new Error();
  if (mode === 'create-client') {
    // Refuse to create a second credential when vault lookup fails.
    const list = pass(['item', 'list', '--vault-name', vault, '--output', 'json']);
    if (!list || list.includes(clientTitle)) throw new Error();
    pass(
      ['item', 'create', 'login', '--vault-name', vault, '--from-template', '-'],
      JSON.stringify({
        title: clientTitle,
        password: Buffer.from(generateSecretKey()).toString('hex'),
        username: null,
        email: null,
        totp_uri: null,
        urls: [],
        extra_fields: [],
      })
    );
    return;
  }
  const read = (title) =>
    pass(['item', 'view', '--vault-name', vault, '--item-title', title, '--field', 'password']);
  const clientKey = read(clientTitle);
  const bunker = read(signerTitle);
  if (mode === 'pair') {
    const signer = await connectShopSigner({ npub: process.env.MERCHANT_NPUB, clientKey, bunker });
    await deadline(signer.ping());
    await signer.close();
    return;
  }
  if (process.stdout.isTTY || !/^[a-f0-9]{64}$/.test(clientKey)) throw new Error();
  const url = new URL(bunker);
  const relays = url.searchParams.getAll('relay');
  if (
    url.protocol !== 'bunker:' ||
    !/^[a-f0-9]{64}$/.test(url.hostname) ||
    !relays.length ||
    relays.some((r) => new URL(r).protocol !== 'wss:')
  )
    throw new Error();
  // Only export public connection details and the dedicated client credential.
  const query = new URLSearchParams(relays.map((r) => ['relay', r]));
  process.stdout.write(
    JSON.stringify({ client_key: clientKey, bunker_uri: 'bunker://' + url.hostname + '?' + query })
  );
}

run()
  .then(() => (process.exitCode = 0))
  .catch(() => {
    console.error('Provisioning failed. Check access, unique item names and signer approval.');
    process.exitCode = 1;
  })
  .finally(() => {
    if (mode === 'pair') process.exit(process.exitCode);
  });
