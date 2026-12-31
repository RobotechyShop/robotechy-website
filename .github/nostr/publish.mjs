import { readFileSync, appendFileSync } from 'node:fs';
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46';
import { getPublicKey } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import { buildNote, publish, shop, pairForNotes } from './note.mjs';

const env = process.env;
const log = console.log;
// Never forward library errors, signer responses or relay diagnostics to Actions.
console.log = console.warn = console.debug = console.error = () => {};
async function main() {
  if (env.GITHUB_ACTIONS !== 'true') throw Error();
  const note = buildNote(
    env.GITHUB_REPOSITORY,
    env.TAG,
    JSON.parse(readFileSync(process.argv[2], 'utf8'))
  );
  const client = env.NOSTR_RELEASE_CLIENT_KEY;
  const uri = env.NOSTR_RELEASE_BUNKER_URI;
  if (!/^[0-9a-f]{64}$/i.test(client) || !uri?.startsWith('bunker://')) {
    log('::error::Configure a dedicated release client and Amber connection in this repository.');
    throw Error();
  }
  const key = Uint8Array.from(Buffer.from(client, 'hex'));
  const pointer = await parseBunkerInput(uri);
  if (
    getPublicKey(key) === shop ||
    !pointer?.relays.length ||
    !pointer.relays.every((url) => new URL(url).protocol === 'wss:')
  )
    throw Error();
  const pool = new SimplePool();
  try {
    const signer = BunkerSigner.fromBunker(key, pointer, { pool });
    log('Waiting for RobotechyShop in Amber. Approve only the expected public note.');
    await pairForNotes(signer, pointer, env.GITHUB_REPOSITORY);
    const link = await publish(note, signer, pool);
    appendFileSync(env.GITHUB_STEP_SUMMARY, '[View the RobotechyShop post](' + link + ')\n');
  } finally {
    key.fill(0);
    pool.destroy();
  }
}
main()
  .then(() => process.exit(0))
  .catch(() => {
    log(
      '::error::Release announcement failed. Check the release, signer identity, permissions and relay availability.'
    );
    process.exit(1);
  });
