// The only shared input is a read-only heartbeat. Never serve its raw bytes.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function availability(raw, now = Date.now()) {
  try {
    const data = JSON.parse(raw);
    const age = now - Date.parse(data.checkedAt);
    if (data.lightning === 'ok' && age >= 0 && age < 150000) return 'ok';
  } catch {
    /* A missing or malformed heartbeat disables checkout. */
  }
  return 'unavailable';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let raw;
  try {
    raw = readFileSync('/run/payment-status/payments-status.json', 'utf8');
  } catch {}
  const file = '/app/dist/payments-status.json';
  writeFileSync(
    file + '.tmp',
    JSON.stringify({ lightning: availability(raw), checkedAt: new Date().toISOString() })
  );
  renameSync(file + '.tmp', file);
}
