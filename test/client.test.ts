import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthError, ConfigError, HttpError, InputError, TimeoutError, VivaApiError, VivaClient } from '../src/index.ts';
import { BIG_ORDER, fakeClient, transactionJson, TX_ID } from './helpers.ts';

test('environment is required: no silent default to live or demo', () => {
  assert.throws(() => new VivaClient({} as never), ConfigError);
  assert.throws(() => new VivaClient({ environment: 'production' as never }), ConfigError);
});

test('token: Basic client credentials, form body, cached, one request for parallel callers', async () => {
  const { client, sent } = fakeClient({});
  const [a, b] = await Promise.all([client.getAccessToken(), client.getAccessToken()]);
  await client.getAccessToken();
  assert.equal(a, 'tok-1');
  assert.equal(b, 'tok-1');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, 'https://demo-accounts.vivapayments.com/connect/token');
  assert.equal(sent[0]!.headers.Authorization, 'Basic ' + Buffer.from('client-id:client-secret').toString('base64'));
  assert.equal(sent[0]!.body, 'grant_type=client_credentials');
});

test('token: wrong credentials (400 invalid_client) become AuthError; a failed fetch is not cached', async () => {
  let calls = 0;
  const { client } = fakeClient({
    'POST /connect/token': () => (++calls === 1 ? { status: 400, body: { error: 'invalid_client' } } : { body: { access_token: 'tok-2', expires_in: 3600 } }),
  });
  await assert.rejects(client.getAccessToken(), AuthError);
  assert.equal(await client.getAccessToken(), 'tok-2');
});

test('token: missing Smart Checkout credentials is a ConfigError, nothing sent', async () => {
  const { client, sent } = fakeClient({}, { clientId: '' });
  await assert.rejects(client.createOrder({ amount: 100 }), ConfigError);
  assert.equal(sent.length, 0);
});

test('createOrder keeps a 19-digit order code exact and builds the demo checkout URL', async () => {
  const { client, sent } = fakeClient({ 'POST /checkout/v2/orders': { body: `{"orderCode":${BIG_ORDER}}` } }, { sourceCode: '1234' });
  const order = await client.createOrder({ amount: 1250, customerTrns: 'Order 42' });
  assert.equal(order.orderCode, BIG_ORDER);
  assert.equal(order.checkoutUrl, `https://demo.vivapayments.com/web/checkout?ref=${BIG_ORDER}`);
  const call = sent[1]!;
  assert.equal(call.url, 'https://demo-api.vivapayments.com/checkout/v2/orders');
  assert.equal(call.headers.Authorization, 'Bearer tok-1');
  assert.deepEqual(JSON.parse(call.body!), { amount: 1250, customerTrns: 'Order 42', sourceCode: '1234', paymentTimeout: 1800 });
});

test('live uses the live hosts', async () => {
  const { client, sent } = fakeClient({ 'POST /checkout/v2/orders': { body: '{"orderCode":7680701046572600}' } }, { environment: 'live' });
  const order = await client.createOrder({ amount: 100 });
  assert.equal(sent[0]!.url, 'https://accounts.vivapayments.com/connect/token');
  assert.equal(sent[1]!.url, 'https://api.vivapayments.com/checkout/v2/orders');
  assert.equal(order.checkoutUrl, 'https://www.vivapayments.com/web/checkout?ref=7680701046572600');
  assert.equal(client.checkoutUrl(order.orderCode, { color: '#1a2B3c' }), 'https://www.vivapayments.com/web/checkout?ref=7680701046572600&color=1a2B3c');
  assert.throws(() => client.checkoutUrl('12a'), InputError);
});

test('an expired token (401) is renewed once and the call repeated', async () => {
  let tokens = 0;
  let orders = 0;
  const { client } = fakeClient({
    'POST /connect/token': () => ({ body: { access_token: `tok-${++tokens}`, expires_in: 3600 } }),
    'POST /checkout/v2/orders': (s) => (++orders === 1 ? { status: 401, body: '' } : { body: `{"orderCode":1${s.headers.Authorization === 'Bearer tok-2' ? 2 : 0}}` }),
  });
  assert.equal((await client.createOrder({ amount: 100 })).orderCode, '12');
  assert.equal(tokens, 2);
});

test('a second 401 is reported, not looped', async () => {
  const { client } = fakeClient({ 'POST /checkout/v2/orders': { status: 401, body: '' } });
  await assert.rejects(client.createOrder({ amount: 100 }), AuthError);
});

test('createOrder timeout is marked outcomeUnknown', async () => {
  const { client } = fakeClient({
    'POST /checkout/v2/orders': () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    },
  });
  await assert.rejects(client.createOrder({ amount: 100 }), (e: unknown) => e instanceof TimeoutError && e.outcomeUnknown);
});

test('getTransaction normalizes the answer and returns null for an unknown ID', async () => {
  const { client } = fakeClient({ [`GET /checkout/v2/transactions/${TX_ID}`]: { body: transactionJson() } });
  const t = (await client.getTransaction(TX_ID))!;
  assert.equal(t.transactionId, TX_ID);
  assert.equal(t.orderCode, BIG_ORDER);
  assert.equal(t.statusId, 'F');
  assert.equal(t.amount, 30);
  assert.equal(t.amountCents, 3000);
  assert.equal(t.currencyCode, '978');
  assert.equal(t.merchantTrns, '42');

  const missing = fakeClient({ [`GET /checkout/v2/transactions/${TX_ID}`]: { status: 404, body: '' } });
  assert.equal(await missing.client.getTransaction(TX_ID), null);
});

test('getTransaction refuses anything but a UUID before sending (no path injection)', async () => {
  const { client, sent } = fakeClient({});
  for (const id of ['../orders', '', 'abc', `${TX_ID}/x`]) await assert.rejects(client.getTransaction(id), InputError);
  assert.equal(sent.length, 0);
});

test('verifyPayment: paid only when finished, same order, same amount', async () => {
  const cases: [Record<string, string>, { orderCode: string; amount: number; currencyCode?: string }, boolean, string | null][] = [
    [{}, { orderCode: BIG_ORDER, amount: 3000 }, true, null],
    [{}, { orderCode: BIG_ORDER, amount: 3000, currencyCode: '978' }, true, null],
    // Someone else's paid transaction used for my order.
    [{}, { orderCode: '9123456789012345679', amount: 3000 }, false, 'order_mismatch'],
    [{ amount: '0.30' }, { orderCode: BIG_ORDER, amount: 3000 }, false, 'amount_mismatch'],
    [{ statusId: '"A"' }, { orderCode: BIG_ORDER, amount: 3000 }, false, 'pending'],
    [{ statusId: '"E"' }, { orderCode: BIG_ORDER, amount: 3000 }, false, 'not_paid'],
    [{ statusId: '"R"' }, { orderCode: BIG_ORDER, amount: 3000 }, false, 'not_paid'],
    [{ currencyCode: '"826"' }, { orderCode: BIG_ORDER, amount: 3000, currencyCode: '978' }, false, 'currency_mismatch'],
  ];
  for (const [over, input, paid, reason] of cases) {
    const { client } = fakeClient({ [`GET /checkout/v2/transactions/${TX_ID}`]: { body: transactionJson(over) } });
    const r = await client.verifyPayment({ transactionId: TX_ID, ...input });
    assert.equal(r.paid, paid, JSON.stringify(over));
    assert.equal(r.reason, reason, JSON.stringify(over));
  }
  const { client } = fakeClient({ [`GET /checkout/v2/transactions/${TX_ID}`]: { status: 404, body: '' } });
  assert.deepEqual(await client.verifyPayment({ transactionId: TX_ID, orderCode: BIG_ORDER, amount: 3000 }), { paid: false, reason: 'not_found', transaction: null });
  await assert.rejects(client.verifyPayment({ transactionId: TX_ID, orderCode: BIG_ORDER, amount: 30.5 }), InputError);
});

test('getWebhookKey uses Merchant ID + API key and is cached', async () => {
  const { client, sent } = fakeClient({ 'GET /api/messages/config/token': { body: { Key: 'B3248222FDCD1885' } } });
  assert.equal(await client.getWebhookKey(), 'B3248222FDCD1885');
  assert.equal(await client.getWebhookKey(), 'B3248222FDCD1885');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, 'https://demo.vivapayments.com/api/messages/config/token');
  assert.equal(sent[0]!.headers.Authorization, 'Basic ' + Buffer.from('merchant-id:api-key').toString('base64'));
});

test('merchant calls without Merchant ID / API key are a ConfigError', async () => {
  const { client, sent } = fakeClient({}, { apiKey: '' });
  await assert.rejects(client.getWebhookKey(), ConfigError);
  await assert.rejects(client.refund(TX_ID, { amount: 100 }), ConfigError);
  assert.equal(sent.length, 0);
});

const OK_LEGACY = { Amount: 1.0, StatusId: 'F', TransactionId: '1289e200-6891-4739-afe5-5c13e839545b', ErrorCode: 0, ErrorText: null, EventId: 0, Success: true, CurrencyCode: '978' };

test('refund: DELETE with amount in cents and source code, returns the refund transaction', async () => {
  const { client, sent } = fakeClient({ [`DELETE /api/transactions/${TX_ID}`]: { body: OK_LEGACY } });
  const t = await client.refund(TX_ID, { amount: 100, sourceCode: '1234' });
  assert.equal(sent[0]!.method, 'DELETE');
  assert.equal(sent[0]!.url, `https://demo.vivapayments.com/api/transactions/${TX_ID}?amount=100&sourceCode=1234`);
  assert.equal(t.statusId, 'F');
  assert.equal(t.amountCents, 100);
  assert.equal(t.transactionId, '1289e200-6891-4739-afe5-5c13e839545b');
});

test('refund requires an explicit amount: no "refund everything" by omission', async () => {
  const { client, sent } = fakeClient({});
  await assert.rejects(client.refund(TX_ID, {} as never), InputError);
  await assert.rejects(client.refund(TX_ID, { amount: 1.5 }), InputError);
  assert.equal(sent.length, 0);
});

test('refund refused by Viva in a 200 answer becomes VivaApiError with EventId', async () => {
  const { client } = fakeClient({
    [`DELETE /api/transactions/${TX_ID}`]: { body: { Amount: null, StatusId: 'E', ErrorCode: 400, ErrorText: 'PaymentsInvalidAmountForVoid', EventId: 2056, Success: false } },
  });
  await assert.rejects(client.refund(TX_ID, { amount: 999999 }), (e: unknown) => e instanceof VivaApiError && e.eventId === 2056 && e.errorText === 'PaymentsInvalidAmountForVoid' && !e.outcomeUnknown);
});

test('refund refused with an HTTP 4xx that carries ErrorText also becomes VivaApiError', async () => {
  const { client } = fakeClient({
    [`DELETE /api/transactions/${TX_ID}`]: { status: 403, body: { ErrorCode: 403, ErrorText: 'PaymentsNonReversibleTransaction', EventId: 2055 } },
  });
  // 403 is treated as a credentials problem first; a 400 with the same body is a VivaApiError.
  await assert.rejects(client.refund(TX_ID, { amount: 100 }), AuthError);
  const second = fakeClient({ [`DELETE /api/transactions/${TX_ID}`]: { status: 400, body: { ErrorCode: 400, ErrorText: 'Negative or zero amount in reversal', EventId: 1 } } });
  await assert.rejects(second.client.refund(TX_ID, { amount: 100 }), (e: unknown) => e instanceof VivaApiError && e.eventId === 1);
});

test('a 5xx on a refund is marked outcomeUnknown', async () => {
  const { client } = fakeClient({ [`DELETE /api/transactions/${TX_ID}`]: { status: 502, body: 'Bad gateway' } });
  await assert.rejects(client.refund(TX_ID, { amount: 100 }), (e: unknown) => e instanceof HttpError && e.status === 502 && e.outcomeUnknown);
});

test('capture and chargeRecurring POST the amount in cents to the original transaction', async () => {
  const { client, sent } = fakeClient({ [`POST /api/transactions/${TX_ID}`]: { body: OK_LEGACY } }, { sourceCode: '1234' });
  await client.capture(TX_ID, { amount: 10000, customerTrns: 'Hotel booking', tipAmount: 0 });
  await client.chargeRecurring(TX_ID, { amount: 500, merchantTrns: 'Sub 7', installments: 0 });
  assert.deepEqual(JSON.parse(sent[0]!.body!), { amount: 10000, customerTrns: 'Hotel booking', sourceCode: '1234', tipAmount: 0 });
  assert.deepEqual(JSON.parse(sent[1]!.body!), { amount: 500, merchantTrns: 'Sub 7', sourceCode: '1234', installments: 0 });
  assert.equal(sent[0]!.headers.Authorization, 'Basic ' + Buffer.from('merchant-id:api-key').toString('base64'));
});
