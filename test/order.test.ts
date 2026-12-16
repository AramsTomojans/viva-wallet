import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOrderBody, InputError, toCents, fromCents } from '../src/index.ts';

test('toCents rounds float noise and refuses sub-cent amounts', () => {
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents(12.5), 1250);
  assert.throws(() => toCents(1.005 + 0.0001), InputError);
  assert.throws(() => toCents(Number.NaN), InputError);
  assert.equal(fromCents(1250), 12.5);
});

test('a minimal order gets the amount, the default timeout and the default source', () => {
  const body = buildOrderBody({ amount: 1250 }, { sourceCode: '1234' });
  assert.deepEqual(body, { amount: 1250, sourceCode: '1234', paymentTimeout: 1800 });
});

test('the full order is shaped as Viva expects', () => {
  const body = buildOrderBody(
    {
      amount: 2000,
      customerTrns: ' Tipster League, week 3 ',
      merchantTrns: 'ORD-42',
      customer: { email: 'a@b.gr', fullName: 'Name', phone: '6900000000', countryCode: 'gr', requestLang: 'el-GR' },
      sourceCode: '5678',
      paymentTimeout: 290,
      maxInstallments: 3,
      tags: ['web'],
      currencyCode: '978',
      extra: { dynamicDescriptor: 'SHOP' },
    },
    { sourceCode: '1234' },
  );
  assert.deepEqual(body, {
    amount: 2000,
    customerTrns: 'Tipster League, week 3',
    merchantTrns: 'ORD-42',
    customer: { email: 'a@b.gr', fullName: 'Name', phone: '6900000000', countryCode: 'GR', requestLang: 'el-GR' },
    sourceCode: '5678',
    paymentTimeout: 290,
    maxInstallments: 3,
    tags: ['web'],
    currencyCode: '978',
    dynamicDescriptor: 'SHOP',
  });
});

test('amounts must be whole cents: euros by mistake are refused, not multiplied silently', () => {
  for (const amount of [12.5, 0, -100, Number.NaN, '1250' as unknown as number]) {
    assert.throws(() => buildOrderBody({ amount }, {}), (e: unknown) => e instanceof InputError && e.code === 'VIVA_BAD_AMOUNT', String(amount));
  }
  // An open-amount order may start at 0.
  assert.equal(buildOrderBody({ amount: 0, disableExactAmount: true }, {}).amount, 0);
});

test('combinations Viva refuses are caught before sending', () => {
  const bad: Parameters<typeof buildOrderBody>[0][] = [
    { amount: 100, preauth: true, allowRecurring: true },
    { amount: 100, preauth: true, maxInstallments: 3 },
    { amount: 100, preauth: true, tipAmount: 10 },
    { amount: 100, forceMaxInstallments: true },
    { amount: 100, tipAmount: 200 },
    { amount: 100, cardTokens: Array.from({ length: 11 }, (_, i) => `ct_${i}`) },
    { amount: 0, disableExactAmount: true, cardTokens: ['ct_1'] },
    { amount: 100, customer: { email: 'not-an-email' } },
    { amount: 100, customer: { countryCode: 'GRC' } },
    { amount: 100, currencyCode: 'EUR' },
    { amount: 100, paymentTimeout: 0 },
    { amount: 100, tags: [1 as unknown as string] },
  ];
  for (const input of bad) assert.throws(() => buildOrderBody(input, {}), InputError, JSON.stringify(input));
});
