import { InputError } from './errors.ts';
import { asRecord, parseJson } from './http.ts';
import { parseTransaction, type Transaction } from './transaction.ts';

/** EventTypeId values for merchants, from Viva's webhooks page. */
export const WebhookEvent = {
  /** A customer's payment succeeded. */
  TransactionPaymentCreated: 1796,
  /** A refund went through. */
  TransactionReversalCreated: 1797,
  /** A customer's payment failed. They may retry and still pay later (then 1796 comes). */
  TransactionFailed: 1798,
  /** Viva took its commission. */
  TransactionPriceCalculated: 1799,
  /** A wallet balance changed. */
  AccountTransactionCreated: 2054,
  /** An order was cancelled (cancel/back button on Smart Checkout, or via API). */
  OrderUpdated: 4865,
} as const;

const EVENT_NAMES: Record<number, string> = Object.fromEntries(Object.entries(WebhookEvent).map(([k, v]) => [v, k]));

export interface WebhookNotification {
  eventTypeId: number;
  /** "TransactionPaymentCreated" and so on, or null for an event this library does not name. */
  eventName: string | null;
  /** UTC time Viva created the notification. */
  created: string | null;
  correlationId: string | null;
  messageId: string | null;
  /** EventData read as a transaction. Do NOT trust it as proof of payment: see verifyPayment(). */
  transaction: Transaction;
  raw: Record<string, unknown>;
}

/**
 * Reads a webhook POST body. Pass the raw body (string or Buffer) if you can:
 * then order codes above Number.MAX_SAFE_INTEGER keep every digit.
 *
 * This only reads; it does not prove the call came from Viva. Anyone can POST
 * this JSON to your endpoint. Before you mark an order paid, call
 * client.verifyPayment() with the transactionId from here, and restrict the
 * endpoint to Viva's IPs (isVivaWebhookIp).
 */
export function parseWebhook(body: unknown): WebhookNotification {
  let value: unknown = body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) value = parseJson(body.toString(), 'webhook');
  const o = asRecord(value, 'webhook');
  const eventTypeId = o.EventTypeId;
  if (typeof eventTypeId !== 'number') throw new InputError('VIVA_BAD_WEBHOOK', 'Not a Viva webhook: EventTypeId is missing');
  const data = o.EventData;
  if (data === null || typeof data !== 'object') throw new InputError('VIVA_BAD_WEBHOOK', 'Not a Viva webhook: EventData is missing');
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    eventTypeId,
    eventName: EVENT_NAMES[eventTypeId] ?? null,
    created: s(o.Created),
    correlationId: s(o.CorrelationId),
    messageId: s(o.MessageId),
    transaction: parseTransaction(data, 'webhook EventData'),
    raw: o,
  };
}

/** Webhook source addresses published by Viva (webhooks page, checked December 2026). */
export const VIVA_WEBHOOK_IPS = {
  live: ['51.138.37.238', '40.127.253.112/28', '51.105.129.192/28', '20.54.89.16', '4.223.76.50', '51.12.157.0/28'],
  demo: ['20.50.240.57', '40.74.20.78', '195.167.87.181', '195.167.87.180', '20.13.195.185', '135.225.16.50'],
} as const;

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return parts.reduce((acc, p) => acc * 256 + p, 0);
}

/**
 * True if `ip` is one of Viva's webhook addresses for that environment.
 * Accepts the IPv4-mapped IPv6 form Node often gives ("::ffff:51.138.37.238").
 * Behind a proxy, pass the client address the proxy reports, not the proxy's.
 */
export function isVivaWebhookIp(ip: string, environment: 'live' | 'demo'): boolean {
  if (typeof ip !== 'string') return false;
  const addr = ipv4ToInt(ip.trim().replace(/^::ffff:/i, ''));
  if (addr === null) return false;
  return VIVA_WEBHOOK_IPS[environment].some((entry) => {
    const [base, bitsText] = entry.split('/');
    const b = ipv4ToInt(base ?? '');
    if (b === null) return false;
    const bits = bitsText === undefined ? 32 : Number(bitsText);
    const size = 2 ** (32 - bits);
    return Math.floor(addr / size) === Math.floor(b / size);
  });
}
