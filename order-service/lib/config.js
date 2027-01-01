/**
 * Get optional environment variable with default
 */
function getEnv(name, defaultValue = '') {
  return process.env[name] || defaultValue;
}

// Configuration object
export const config = {
  // Lightning Address for invoice generation. Optional: when unset or
  // unreachable the service still runs, holds incoming orders and reports
  // payments as unavailable (lib/lightningHealth.js) until it recovers.
  lightningAddress: getEnv('LIGHTNING_ADDRESS').trim(),

  // Fallback relays (comma-separated). Default matches DEFAULT_SHOP_RELAYS in
  // ./archiveConfig.js and src/lib/shopRelays.ts — the family relay first (it
  // may be unreachable; publishing succeeds if ANY relay accepts).
  fallbackRelays: getEnv(
    'FALLBACK_RELAYS',
    'wss://relay.weeksfamily.me,wss://relay.ditto.pub,wss://relay.primal.net,wss://relay.damus.io,wss://relay.plebeian.market'
  )
    .split(',')
    .map(r => r.trim())
    .filter(Boolean),
};

export default config;
