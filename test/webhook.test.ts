import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputError, isVivaWebhookIp, parseWebhook, WebhookEvent } from '../src/index.ts';
import { BIG_ORDER } from './helpers.ts';

const RAW = `{"Url":"https://shop.example/viva","EventData":{"Email":"customer@example.com","Amount":10,"OrderCode":${BIG_ORDER},"StatusId":"F","TransactionId":"997ab1e3-e6ce-45c9-970d-4d902f27ce71","CurrencyCode":"978","MerchantTrns":"ORD-42","CustomerTrns":"Order 42","TransactionTypeId":5,"Tags":["a"]},"Created":"2021-09-02T07:39:28.8496795Z","CorrelationId":"21-245-DB33F8C9","EventTypeId":1796,"MessageId":"e8b09fc2-d4a4-43fc-8251-acd87ad04d96","MessageTypeId":512}`;

test('parseWebhook reads a payment from the raw body and keeps the order code exact', () => {
  for (const body of [RAW, Buffer.from(RAW)]) {
    const n = parseWebhook(body);
    assert.equal(n.eventTypeId, WebhookEvent.TransactionPaymentCreated);
    assert.equal(n.eventName, 'TransactionPaymentCreated');
    assert.equal(n.transaction.orderCode, BIG_ORDER);
    assert.equal(n.transaction.transactionId, '997ab1e3-e6ce-45c9-970d-4d902f27ce71');
    assert.equal(n.transaction.amountCents, 1000);
    assert.equal(n.transaction.merchantTrns, 'ORD-42');
    assert.equal(n.correlationId, '21-245-DB33F8C9');
  }
});

test('parseWebhook accepts an already parsed object and unknown events', () => {
  const n = parseWebhook({ EventTypeId: 768, EventData: { Amount: 5 } });
  assert.equal(n.eventName, null);
  assert.equal(n.transaction.amount, 5);
});

test('parseWebhook refuses what is not a Viva webhook', () => {
  for (const body of ['', 'not json', '{}', '{"EventTypeId":1796}', null, 42]) {
    assert.throws(() => parseWebhook(body), (e: unknown) => e instanceof InputError || (e as Error).name === 'BadResponseError', String(body));
  }
});

test('isVivaWebhookIp: exact IPs, /28 ranges, IPv4-mapped form, environment kept apart', () => {
  assert.equal(isVivaWebhookIp('51.138.37.238', 'live'), true);
  assert.equal(isVivaWebhookIp('::ffff:51.138.37.238', 'live'), true);
  assert.equal(isVivaWebhookIp('40.127.253.112', 'live'), true);
  assert.equal(isVivaWebhookIp('40.127.253.127', 'live'), true);
  assert.equal(isVivaWebhookIp('40.127.253.128', 'live'), false);
  assert.equal(isVivaWebhookIp('40.127.253.111', 'live'), false);
  assert.equal(isVivaWebhookIp('20.50.240.57', 'demo'), true);
  assert.equal(isVivaWebhookIp('20.50.240.57', 'live'), false);
  assert.equal(isVivaWebhookIp('51.138.37.238', 'demo'), false);
  for (const ip of ['', '1.2.3', '999.1.1.1', '::1', 'abc', undefined as unknown as string]) assert.equal(isVivaWebhookIp(ip, 'live'), false, JSON.stringify(ip));
});
