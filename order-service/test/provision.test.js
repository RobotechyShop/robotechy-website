import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('Pass provisioning uses stdin, suppresses secrets and strips pairing data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shop-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = join(dir, 'pass-cli');
  writeFileSync(
    mock,
    `#!/bin/sh
case "$2" in
 list) echo '{"items":[]}' ;;
 create) node -e 'const item=JSON.parse(require("fs").readFileSync(0)); if (!/^[0-9a-f]{64}$/.test(item.password)) process.exit(1)' ;;
 view) case "$6" in
    *client) echo '${'1'.repeat(64)}' ;;
    *bunker) echo 'bunker://${'a'.repeat(64)}?relay=wss%3A%2F%2Frelay.example&secret=throwaway' ;;
    *) exit 1 ;;
    esac ;;
 *) exit 1 ;;
esac
`,
    { mode: 0o700 }
  );
  const run = (mode) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../provision.mjs', import.meta.url)), mode, 'fixture'],
      { timeout: 4000, encoding: 'utf8', env: { PATH: dir + ':' + process.env.PATH } }
    );
  const created = run('create-client');
  assert.equal(created.status, 0);
  assert.equal(created.stdout, '');
  const runtime = run('export-runtime');
  assert.equal(runtime.status, 0);
  assert.equal(runtime.stderr, '');
  assert.equal(JSON.parse(runtime.stdout).client_key, '1'.repeat(64));
  assert.ok(!runtime.stdout.includes('throwaway'));
});
