import { AuthError, BadResponseError, ConfigError, HttpError, InputError, VivaApiError } from './errors.ts';
import { asRecord, basic, parseJson, request, type FetchLike } from './http.ts';
import { assertCents } from './money.ts';
import { buildOrderBody, type OrderInput } from './order.ts';
import { parseTransaction, TransactionStatus, type Transaction } from './transaction.ts';

export type Environment = 'demo' | 'live';

export interface VivaClientOptions {
  /** "demo" for the sandbox, "live" for real money. Required on purpose: no default. */
  environment: Environment;
  /** Smart Checkout credentials (Settings > API Access > Smart Checkout Credentials). For orders and transactions. */
  clientId?: string;
  clientSecret?: string;
  /** Merchant ID and API key (Settings > API Access). For refunds, captures, recurring charges and the webhook key. */
  merchantId?: string;
  apiKey?: string;
  /** Default 4-digit payment source code for new orders. Without it Viva uses the "Default" source. */
  sourceCode?: string;
  /** Per request. Default 30000 ms. */
  timeoutMs?: number;
  /** For tests or a proxy. Default: global fetch. */
  fetch?: FetchLike;
}

interface Hosts {
  accounts: string;
  api: string;
  legacy: string;
}

const HOSTS: Record<Environment, Hosts> = {
  demo: { accounts: 'https://demo-accounts.vivapayments.com', api: 'https://demo-api.vivapayments.com', legacy: 'https://demo.vivapayments.com' },
  live: { accounts: 'https://accounts.vivapayments.com', api: 'https://api.vivapayments.com', legacy: 'https://www.vivapayments.com' },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORDER_CODE = /^\d{1,20}$/;

export interface CreatedOrder {
  /** Keep it as a string: it can exceed Number.MAX_SAFE_INTEGER. */
  orderCode: string;
  /** Where to redirect the customer (a real redirect, not an iframe: Viva disables Apple Pay and more in iframes). */
  checkoutUrl: string;
}

export interface VerifyPaymentInput {
  /** The `t` query parameter on your success URL, or EventData.TransactionId from the webhook. */
  transactionId: string;
  /** The order code you stored when you created the order. */
  orderCode: string | number;
  /** The amount in cents you asked for. */
  amount: number;
  /** ISO 4217 numeric, "978" for EUR. Checked only if given. */
  currencyCode?: string;
}

export type VerifyFailure = 'not_found' | 'order_mismatch' | 'amount_mismatch' | 'currency_mismatch' | 'pending' | 'not_paid';

export interface VerifyPaymentResult {
  /** True only when Viva says this transaction finished (F), belongs to this order and is for this amount. */
  paid: boolean;
  /** Why not, when paid is false. "pending" means try again later (asynchronous payment methods). */
  reason: VerifyFailure | null;
  transaction: Transaction | null;
}

export interface RefundOptions {
  /** Cents. Always required: there is no "refund everything" default, so a typo cannot refund too much. */
  amount: number;
  /** Payment source to refund from. Without it Viva uses "Default". */
  sourceCode?: string;
  currencyCode?: string;
}

export interface ChargeOptions {
  /** Cents. */
  amount: number;
  customerTrns?: string;
  merchantTrns?: string;
  sourceCode?: string;
  /** Tip in cents (for a capture, the tip goes here, not on the order). */
  tipAmount?: number;
  installments?: number;
  currencyCode?: string;
}

export class VivaClient {
  readonly environment: Environment;
  private readonly hosts: Hosts;
  private readonly opts: VivaClientOptions;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;
  private token: { value: string; expiresAt: number } | null = null;
  private tokenPending: Promise<string> | null = null;
  private webhookKey: string | null = null;

  constructor(opts: VivaClientOptions) {
    if (!opts || (opts.environment !== 'demo' && opts.environment !== 'live')) {
      throw new ConfigError('VIVA_CONFIG', 'environment must be "demo" or "live"');
    }
    if (opts.sourceCode !== undefined && typeof opts.sourceCode !== 'string') {
      throw new ConfigError('VIVA_CONFIG', 'sourceCode must be a string ("1234"), as Viva shows it');
    }
    this.environment = opts.environment;
    this.hosts = HOSTS[opts.environment];
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  // ---------- OAuth2 ----------

  /** A bearer token for the checkout API. Cached until a minute before it expires; parallel callers share one request. */
  async getAccessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    this.tokenPending ??= this.fetchToken().finally(() => {
      this.tokenPending = null;
    });
    return this.tokenPending;
  }

  private async fetchToken(): Promise<string> {
    const { clientId, clientSecret } = this.opts;
    if (!clientId || !clientSecret) throw new ConfigError('VIVA_CONFIG', 'clientId and clientSecret (Smart Checkout credentials) are required for this call');
    const res = await request({
      method: 'POST',
      url: `${this.hosts.accounts}/connect/token`,
      headers: { Authorization: basic(clientId, clientSecret), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      timeoutMs: this.timeoutMs,
      fetch: this.fetchFn,
      changesData: false,
    }).catch((err: unknown) => {
      // The identity server answers 400 invalid_client for wrong credentials.
      if (err instanceof HttpError && err.status === 400) {
        throw new AuthError('VIVA_UNAUTHORIZED', `Viva refused the Smart Checkout credentials (${this.environment}). Demo and live credentials are different.`, { cause: err });
      }
      throw err;
    });
    const o = asRecord(parseJson(res.body, 'token'), 'token');
    const value = o.access_token;
    if (typeof value !== 'string' || !value) throw new BadResponseError('VIVA_BAD_RESPONSE', 'token: no access_token in the answer');
    const expiresIn = typeof o.expires_in === 'number' ? o.expires_in : 3600;
    this.token = { value, expiresAt: Date.now() + Math.max(0, expiresIn - 60) * 1000 };
    return value;
  }

  /** Calls the checkout API with the bearer token; on 401 gets a fresh token and tries once more. */
  private async bearer(method: 'GET' | 'POST', path: string, body: unknown, changesData: boolean) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.getAccessToken();
      try {
        const init = {
          method,
          url: `${this.hosts.api}${path}`,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } as Record<string, string>,
          timeoutMs: this.timeoutMs,
          fetch: this.fetchFn,
          changesData,
        };
        return await request(body === undefined ? init : { ...init, body: JSON.stringify(body) });
      } catch (err) {
        // A 401 is refused before anything happens, so one retry is safe even for createOrder.
        if (attempt === 0 && err instanceof AuthError) {
          this.token = null;
          continue;
        }
        throw err;
      }
    }
  }

  /** Calls the older payments API with Merchant ID and API key. */
  private async merchant(method: 'GET' | 'POST' | 'DELETE', path: string, body: unknown, changesData: boolean) {
    const { merchantId, apiKey } = this.opts;
    if (!merchantId || !apiKey) throw new ConfigError('VIVA_CONFIG', 'merchantId and apiKey are required for this call');
    const init = {
      method,
      url: `${this.hosts.legacy}${path}`,
      headers: { Authorization: basic(merchantId, apiKey), 'Content-Type': 'application/json' } as Record<string, string>,
      timeoutMs: this.timeoutMs,
      fetch: this.fetchFn,
      changesData,
    };
    try {
      return await request(body === undefined ? init : { ...init, body: JSON.stringify(body) });
    } catch (err) {
      // Viva often refuses with a 4xx that still carries ErrorText / EventId: surface them.
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
        const apiErr = legacyError(err.body);
        if (apiErr) throw apiErr;
      }
      throw err;
    }
  }

  // ---------- Smart Checkout ----------

  /** Creates a payment order and returns its code and the page to send the customer to. */
  async createOrder(input: OrderInput): Promise<CreatedOrder> {
    const body = buildOrderBody(input, { sourceCode: this.opts.sourceCode });
    const res = await this.bearer('POST', '/checkout/v2/orders', body, true);
    const o = asRecord(parseJson(res.body, 'createOrder'), 'createOrder');
    const orderCode = o.orderCode;
    if (typeof orderCode !== 'string' || !ORDER_CODE.test(orderCode)) {
      throw new BadResponseError('VIVA_BAD_RESPONSE', 'createOrder: no orderCode in the answer', { outcomeUnknown: true });
    }
    return { orderCode, checkoutUrl: this.checkoutUrl(orderCode) };
  }

  /** The Smart Checkout page for an order. `color` is your brand color as hex without "#". */
  checkoutUrl(orderCode: string | number, options: { color?: string } = {}): string {
    const code = String(orderCode);
    if (!ORDER_CODE.test(code)) throw new InputError('VIVA_BAD_INPUT', `Not a Viva order code: ${code}`);
    let url = `${this.hosts.legacy}/web/checkout?ref=${code}`;
    if (options.color) {
      const color = options.color.replace(/^#/, '');
      if (!/^[0-9a-f]{6}$/i.test(color)) throw new InputError('VIVA_BAD_INPUT', `color must be 6 hex digits, got ${options.color}`);
      url += `&color=${color}`;
    }
    return url;
  }

  /** A transaction by its ID, or null if Viva does not know it. */
  async getTransaction(transactionId: string): Promise<Transaction | null> {
    assertTransactionId(transactionId);
    try {
      const res = await this.bearer('GET', `/checkout/v2/transactions/${transactionId}`, undefined, false);
      const t = parseTransaction(parseJson(res.body, 'getTransaction'), 'getTransaction');
      t.transactionId ??= transactionId;
      return t;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * The one check to run before you mark an order paid, whether you got here
   * from the success URL or from a webhook. It asks Viva directly, so a forged
   * webhook or a hand-made success URL cannot pass. Paid means all of:
   * the transaction exists, StatusId is F, it belongs to this order, and the
   * amount (and currency, if given) is what you asked for.
   */
  async verifyPayment(input: VerifyPaymentInput): Promise<VerifyPaymentResult> {
    const orderCode = String(input?.orderCode ?? '');
    if (!ORDER_CODE.test(orderCode)) throw new InputError('VIVA_BAD_INPUT', `verifyPayment: not a Viva order code: ${orderCode}`);
    const amount = assertCents(input.amount, 'verifyPayment amount');
    const t = await this.getTransaction(input.transactionId);
    if (!t) return { paid: false, reason: 'not_found', transaction: null };
    if (t.orderCode !== orderCode) return { paid: false, reason: 'order_mismatch', transaction: t };
    if (t.statusId === TransactionStatus.Pending) return { paid: false, reason: 'pending', transaction: t };
    if (t.statusId !== TransactionStatus.Finished) return { paid: false, reason: 'not_paid', transaction: t };
    if (t.amountCents !== amount) return { paid: false, reason: 'amount_mismatch', transaction: t };
    if (input.currencyCode && t.currencyCode !== input.currencyCode) return { paid: false, reason: 'currency_mismatch', transaction: t };
    return { paid: true, reason: null, transaction: t };
  }

  // ---------- Webhooks ----------

  /**
   * The key Viva expects back when you press "Verify" on a new webhook URL.
   * Answer Viva's GET on your webhook URL with `{ Key: key }`. Cached after the first call.
   */
  async getWebhookKey(): Promise<string> {
    if (this.webhookKey) return this.webhookKey;
    const res = await this.merchant('GET', '/api/messages/config/token', undefined, false);
    const o = asRecord(parseJson(res.body, 'getWebhookKey'), 'getWebhookKey');
    const key = o.Key ?? o.key;
    if (typeof key !== 'string' || !key) throw new BadResponseError('VIVA_BAD_RESPONSE', 'getWebhookKey: no Key in the answer');
    this.webhookKey = key;
    return key;
  }

  // ---------- Money movements (Merchant ID + API key) ----------

  /**
   * Refunds (or, on the same day, cancels) a payment, fully or partly.
   * Also cancels a pre-auth that you will not capture. Returns the new refund transaction.
   * "Allow refunds" must be ticked in Settings > API Access.
   */
  async refund(transactionId: string, options: RefundOptions): Promise<Transaction> {
    assertTransactionId(transactionId);
    const q = new URLSearchParams({ amount: String(assertCents(options?.amount, 'refund amount')) });
    if (options.sourceCode) q.set('sourceCode', options.sourceCode);
    if (options.currencyCode) q.set('currencyCode', options.currencyCode);
    const res = await this.merchant('DELETE', `/api/transactions/${transactionId}?${q.toString()}`, undefined, true);
    return legacyResult(res.body, 'refund');
  }

  /**
   * Captures a pre-authorization, fully or partly. One capture releases the
   * rest of the hold. "Allow recurring payments and pre-auth captures via API"
   * must be ticked in Settings > API Access.
   */
  async capture(preauthTransactionId: string, options: ChargeOptions): Promise<Transaction> {
    return this.charge(preauthTransactionId, options, 'capture');
  }

  /**
   * Charges a card again from an earlier payment made with allowRecurring: true
   * (subscriptions, merchant-initiated charges). Same API permission as capture().
   */
  async chargeRecurring(initialTransactionId: string, options: ChargeOptions): Promise<Transaction> {
    return this.charge(initialTransactionId, options, 'chargeRecurring');
  }

  private async charge(transactionId: string, options: ChargeOptions, what: string): Promise<Transaction> {
    assertTransactionId(transactionId);
    const body: Record<string, unknown> = { amount: assertCents(options?.amount, `${what} amount`) };
    if (options.customerTrns) body.customerTrns = options.customerTrns;
    if (options.merchantTrns) body.merchantTrns = options.merchantTrns;
    const sourceCode = options.sourceCode ?? this.opts.sourceCode;
    if (sourceCode) body.sourceCode = sourceCode;
    if (options.tipAmount !== undefined) body.tipAmount = assertCents(options.tipAmount, `${what} tipAmount`, { allowZero: true });
    if (options.installments !== undefined) {
      if (!Number.isInteger(options.installments) || options.installments < 0) throw new InputError('VIVA_BAD_INPUT', 'installments must be a whole number');
      body.installments = options.installments;
    }
    if (options.currencyCode) body.currencyCode = options.currencyCode;
    const res = await this.merchant('POST', `/api/transactions/${transactionId}`, body, true);
    return legacyResult(res.body, what);
  }
}

function assertTransactionId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !UUID.test(id)) throw new InputError('VIVA_BAD_INPUT', `Not a Viva transaction ID (a UUID): ${String(id)}`);
}

/** Refund, capture and recurring answers: 200 with Success/StatusId, errors in ErrorCode/ErrorText/EventId. */
function legacyResult(body: string, what: string): Transaction {
  const o = asRecord(parseJson(body, what), what);
  const t = parseTransaction(o, what);
  const failed = o.Success === false || t.statusId === TransactionStatus.Error || (typeof o.ErrorCode === 'number' && o.ErrorCode !== 0);
  if (failed) throw toApiError(o);
  return t;
}

function toApiError(o: Record<string, unknown>): VivaApiError {
  return new VivaApiError(
    typeof o.ErrorCode === 'number' ? o.ErrorCode : null,
    typeof o.ErrorText === 'string' ? o.ErrorText : typeof o.Message === 'string' ? o.Message : '',
    typeof o.EventId === 'number' ? o.EventId : null,
  );
}

function legacyError(body: string): VivaApiError | null {
  try {
    const o = JSON.parse(body) as unknown;
    if (o && typeof o === 'object' && ('ErrorText' in o || 'EventId' in o || 'Message' in o)) return toApiError(o);
  } catch {
    // not JSON: keep the HttpError
  }
  return null;
}
