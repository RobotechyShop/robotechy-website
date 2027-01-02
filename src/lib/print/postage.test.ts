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

const product = (format: string, refs: string[], visibility = 'on-sale') =>
  event(30402, [
    ['d', 'product'],
    ['title', 'Example'],
    ['price', '10', 'GBP'],
    ['type', 'simple', format],
    ['visibility', visibility],
    ...refs.map((id) => ['shipping_option', '30406:shop:' + id, '2.00']),
  ]);
const physical = product('physical', ['local', 'overseas']);
const digital = product('digital', ['online']);

afterEach(() => vi.unstubAllEnvs());

describe('custom print postage', () => {
  it('shows only physical delivery base rates without requiring a country', () => {
    expect(postageOptions([...methods, digital, physical], 'shop').map(postageLabel)).toEqual([
      'local · £5.00',
      'overseas · £15.00',
    ]);
  });

  it('keeps free physical delivery, but excludes paid digital delivery', () => {
    const pickup = rate('collect', '0', 'GB');
    const online = rate('online', '3', 'GB');
    const catalog = [online, pickup, digital, product('physical', ['collect'])];
    expect(postageOptions(catalog, 'shop').map(postageLabel)).toEqual(['collect · £0.00']);
  });

  it('does not infer eligibility from hidden, untyped or other merchants’ products', () => {
    const catalog = [
      ...methods,
      digital,
      product('physical', ['online'], 'hidden'),
      product('', ['local']),
      { ...physical, pubkey: 'other' },
    ];
    expect(postageOptions(catalog, 'shop')).toEqual([]);
    expect(postageOptions([physical, { ...methods[0], pubkey: 'other' }], 'shop')).toEqual([]);
  });

  it('never invents alternatives if the product feed or rates are missing or malformed', () => {
    expect(postageOptions(methods, 'shop')).toEqual([]);
    expect(
      postageOptions(
        [physical, rate('local', 'oops', 'GB'), { ...methods[0], kind: 30017 }],
        'shop'
      )
    ).toEqual([]);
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
