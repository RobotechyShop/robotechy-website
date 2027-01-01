import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeMerchantPubkey, MERCHANT_PUBKEY, PRODUCTION_MERCHANT_NPUB } from '@/lib/merchant';
import { nip19 } from 'nostr-tools';
import { printOwner } from './owner';
import { printPostageAuthor, postageOptions, postageLabel } from './postage';

const event = (kind: number, tags: string[][]) => ({
  kind,
  tags,
  pubkey: 'shop',
  content: '',
  created_at: 1,
  id: 'id',
  sig: 'sig',
});
const rate = (id: string, amount: string, country: string) =>
  event(30406, [
    ['d', id],
    ['title', id],
    ['price', amount, 'GBP'],
    ['country', country],
    ['service', 'standard'],
  ]);
const methods = [rate('local', '5', 'GB'), rate('overseas', '15', 'IE'), rate('online', '0', 'GB')];

afterEach(() => vi.unstubAllEnvs());

describe('custom print postage', () => {
  it('shows all published methods without requiring a destination or product', () => {
    expect(postageOptions(methods).map(postageLabel)).toEqual([
      'local · £5.00',
      'overseas · £15.00',
      'online · £0.00',
    ]);
  });

  it('never invents an alternative when rates are unavailable or malformed', () => {
    expect(postageOptions([])).toEqual([]);
    expect(postageOptions([rate('invalid', 'oops', 'GB'), { ...methods[0], kind: 30017 }])).toEqual(
      []
    );
  });

  it('previews live public postage only when enabled and keeps the test recipient', () => {
    const testShop = 'ab'.repeat(32);
    vi.stubEnv('VITE_MERCHANT_NPUB', nip19.npubEncode(testShop));
    vi.stubEnv('VITE_TEST_MODE', 'true');
    vi.stubEnv('VITE_PREVIEW_SHOP_POSTAGE', 'false');
    expect(printPostageAuthor()).toBe(MERCHANT_PUBKEY);
    vi.stubEnv('VITE_PREVIEW_SHOP_POSTAGE', 'true');
    expect(printPostageAuthor()).toBe(decodeMerchantPubkey(PRODUCTION_MERCHANT_NPUB));
    expect(printOwner()).toBe(testShop);
  });
});
