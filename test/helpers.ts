import { VivaClient, type VivaClientOptions } from '../src/index.ts';

export interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export type Reply = { status?: number; body: unknown; headers?: Record<string, string> } | ((sent: Sent) => { status?: number; body: unknown; headers?: Record<string, string> });

export const TX_ID = 'c90d4902-6245-449f-b2b0-51d99cd09cfe';
/** 19 digits: past Number.MAX_SAFE_INTEGER, so JSON.parse would change it. */
export const BIG_ORDER = '9123456789012345678';

/**
 * A client whose fetch answers by "METHOD path" (path without host and query),
 * records every request, and serves a token unless told otherwise.
 */
export function fakeClient(replies: Record<string, Reply>, opts: Partial<VivaClientOptions> = {}) {
  const sent: Sent[] = [];
  const all: Record<string, Reply> = {
    'POST /connect/token': { body: { access_token: 'tok-1', expires_in: 3600, token_type: 'Bearer' } },
    ...replies,
  };
  const client = new VivaClient({
    environment: 'demo',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    merchantId: 'merchant-id',
    apiKey: 'api-key',
    ...opts,
    fetch: async (url, init) => {
      const u = new URL(url);
      const s: Sent = { method: String(init.method), url, headers: init.headers as Record<string, string>, body: init.body as string | undefined };
      sent.push(s);
      const r = all[`${s.method} ${u.pathname}`];
      if (r === undefined) throw new Error(`no fake reply for ${s.method} ${u.pathname}`);
      const v = typeof r === 'function' ? r(s) : r;
      const text = typeof v.body === 'string' ? v.body : JSON.stringify(v.body);
      return new Response(text, { status: v.status ?? 200, headers: v.headers ?? {} });
    },
  });
  return { client, sent };
}

export function transactionJson(over: Record<string, string> = {}) {
  // Written as text so the order code keeps all its digits, as Viva sends it.
  const f = { orderCode: BIG_ORDER, statusId: '"F"', amount: '30.00', currencyCode: '"978"', ...over };
  return `{"email":"someone@example.com","amount":${f.amount},"orderCode":${f.orderCode},"statusId":${f.statusId},"fullName":"George Seferis","insDate":"2021-12-06T14:32:10.32+02:00","cardNumber":"523929XXXXXX0168","currencyCode":${f.currencyCode},"customerTrns":"Order 42","merchantTrns":"42","transactionTypeId":5,"recurringSupport":false,"totalInstallments":0}`;
}
