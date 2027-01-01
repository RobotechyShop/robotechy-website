import { describe, expect, it } from 'vitest';
import { postageOptions, postageLabel } from './postage';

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
const physical = event(30402, [
  ['type', 'simple', 'physical'],
  ['shipping_option', '30406:shop:local', '2'],
  ['shipping_option', '30406:shop:overseas'],
]);
const digital = event(30402, [
  ['type', 'simple', 'digital'],
  ['shipping_option', '30406:shop:online'],
]);

describe('physical print estimates', () => {
  it('uses only the destination’s physical rates, excluding unrelated listing surcharges', () => {
    const rates = (country: string) =>
      postageOptions(methods, country, [digital, physical]).map(postageLabel);
    expect(rates('GB')).toEqual(['local · £5.00']);
    expect(rates('IE')).toEqual(['overseas · £15.00']);
    expect(rates('DE')).toEqual([]);
  });

  it('leaves postage for confirmation if physical products or their rates are unavailable', () => {
    expect(postageOptions(methods, 'GB', [])).toEqual([]);
    expect(postageOptions(methods, 'GB', [digital])).toEqual([]);
    expect(postageOptions([], 'GB', [physical])).toEqual([]);
    expect(postageOptions([rate('local', '0', 'GB')], 'GB', [physical])).toHaveLength(1);
  });
});
