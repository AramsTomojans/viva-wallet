import { InputError } from './errors.ts';
import { assertCents } from './money.ts';

export interface Customer {
  email?: string;
  fullName?: string;
  phone?: string;
  /** ISO 3166-1 alpha-2, e.g. "GR". Decides which payment methods the customer sees. */
  countryCode?: string;
  /** Language of the payment page, e.g. "el-GR", "en-GB". */
  requestLang?: string;
}

export interface OrderInput {
  /** Amount in cents: 12.50 € = 1250. Use toCents() if you have euros. */
  amount: number;
  /** What the customer pays for. Shown on the payment page and in the receipt. */
  customerTrns?: string;
  /** Your own reference (order number). Comes back in the transaction and the webhook. */
  merchantTrns?: string;
  customer?: Customer;
  /** 4-digit payment source code. Defaults to the client's sourceCode, then Viva's "Default". */
  sourceCode?: string;
  /** Seconds the customer has to pay. Viva's default is 1800 (30 minutes). */
  paymentTimeout?: number;
  /** Hold the money and capture it later with capture(). Not with allowRecurring or installments. */
  preauth?: boolean;
  /** Keep the card for later charges with chargeRecurring(). */
  allowRecurring?: boolean;
  /** Up to this many card installments; 0 = none. */
  maxInstallments?: number;
  /** Make the customer pay in exactly maxInstallments. */
  forceMaxInstallments?: boolean;
  /** Viva e-mails the customer a payment link. */
  paymentNotification?: boolean;
  /** Tip in cents, included in `amount`. */
  tipAmount?: number;
  /** Open amount: the customer types what to pay. */
  disableExactAmount?: boolean;
  disableCash?: boolean;
  disableWallet?: boolean;
  /** ISO 4217 numeric as a string ("978" = EUR). Only when the account has multicurrency. */
  currencyCode?: string;
  /** Free tags for reconciliation. */
  tags?: string[];
  /** Saved card tokens to offer, at most 10. */
  cardTokens?: string[];
  /** Any other Create Payment Order field, sent as is (for example paymentMethodFees, dynamicDescriptor). */
  extra?: Record<string, unknown>;
}

export const DEFAULT_PAYMENT_TIMEOUT = 1800;

function optString(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new InputError('VIVA_BAD_INPUT', `${field} must be a string`);
  return v.trim() || undefined;
}

/** Builds and checks the body of POST /checkout/v2/orders. Throws InputError before anything is sent. */
export function buildOrderBody(input: OrderInput, defaults: { sourceCode?: string | undefined }): Record<string, unknown> {
  if (!input || typeof input !== 'object') throw new InputError('VIVA_BAD_INPUT', 'Order input is required');
  const body: Record<string, unknown> = {};

  body.amount = assertCents(input.amount, 'amount', { allowZero: input.disableExactAmount === true });

  const customerTrns = optString(input.customerTrns, 'customerTrns');
  if (customerTrns) body.customerTrns = customerTrns;
  const merchantTrns = optString(input.merchantTrns, 'merchantTrns');
  if (merchantTrns) body.merchantTrns = merchantTrns;

  if (input.customer) {
    const c = input.customer;
    const customer: Record<string, string> = {};
    const email = optString(c.email, 'customer.email');
    if (email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('VIVA_BAD_INPUT', `customer.email is not an e-mail address: ${email}`);
      customer.email = email;
    }
    const fullName = optString(c.fullName, 'customer.fullName');
    if (fullName) customer.fullName = fullName;
    const phone = optString(c.phone, 'customer.phone');
    if (phone) customer.phone = phone;
    const countryCode = optString(c.countryCode, 'customer.countryCode');
    if (countryCode) {
      if (!/^[A-Za-z]{2}$/.test(countryCode)) throw new InputError('VIVA_BAD_INPUT', `customer.countryCode must be 2 letters (GR), got ${countryCode}`);
      customer.countryCode = countryCode.toUpperCase();
    }
    const requestLang = optString(c.requestLang, 'customer.requestLang');
    if (requestLang) customer.requestLang = requestLang;
    if (Object.keys(customer).length) body.customer = customer;
  }

  const sourceCode = optString(input.sourceCode, 'sourceCode') ?? defaults.sourceCode;
  if (sourceCode) body.sourceCode = sourceCode;

  const timeout = input.paymentTimeout ?? DEFAULT_PAYMENT_TIMEOUT;
  if (!Number.isInteger(timeout) || timeout < 1) throw new InputError('VIVA_BAD_INPUT', `paymentTimeout is in seconds and must be a whole number above 0, got ${String(timeout)}`);
  body.paymentTimeout = timeout;

  for (const flag of ['preauth', 'allowRecurring', 'forceMaxInstallments', 'paymentNotification', 'disableExactAmount', 'disableCash', 'disableWallet'] as const) {
    const v = input[flag];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') throw new InputError('VIVA_BAD_INPUT', `${flag} must be true or false`);
    body[flag] = v;
  }

  if (input.maxInstallments !== undefined) {
    if (!Number.isInteger(input.maxInstallments) || input.maxInstallments < 0) {
      throw new InputError('VIVA_BAD_INPUT', `maxInstallments must be a whole number, 0 or more, got ${String(input.maxInstallments)}`);
    }
    body.maxInstallments = input.maxInstallments;
  }
  if (input.forceMaxInstallments && !input.maxInstallments) {
    throw new InputError('VIVA_BAD_INPUT', 'forceMaxInstallments needs maxInstallments above 0');
  }
  if (input.preauth && (input.allowRecurring || (input.maxInstallments ?? 0) > 0)) {
    throw new InputError('VIVA_BAD_INPUT', 'Viva does not allow pre-authorizations together with recurring payments or installments');
  }

  if (input.tipAmount !== undefined) {
    if (input.preauth) throw new InputError('VIVA_BAD_INPUT', 'With preauth, set the tip when you capture, not on the order (Viva rule)');
    body.tipAmount = assertCents(input.tipAmount, 'tipAmount', { allowZero: true });
    if (!input.disableExactAmount && (body.tipAmount as number) > (body.amount as number)) {
      throw new InputError('VIVA_BAD_INPUT', 'tipAmount is part of amount and cannot be larger than it');
    }
  }

  const currencyCode = optString(input.currencyCode, 'currencyCode');
  if (currencyCode) {
    if (!/^\d{3}$/.test(currencyCode)) throw new InputError('VIVA_BAD_INPUT', `currencyCode is the 3-digit ISO 4217 number ("978" for EUR), got ${currencyCode}`);
    body.currencyCode = currencyCode;
  }

  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string')) throw new InputError('VIVA_BAD_INPUT', 'tags must be an array of strings');
    body.tags = input.tags;
  }

  if (input.cardTokens !== undefined) {
    if (!Array.isArray(input.cardTokens) || input.cardTokens.some((t) => typeof t !== 'string' || !t)) throw new InputError('VIVA_BAD_INPUT', 'cardTokens must be an array of strings');
    if (input.cardTokens.length > 10) throw new InputError('VIVA_BAD_INPUT', 'Viva accepts at most 10 cardTokens');
    if (input.disableExactAmount) throw new InputError('VIVA_BAD_INPUT', 'cardTokens cannot be used with an open amount (disableExactAmount)');
    body.cardTokens = input.cardTokens;
  }

  if (input.extra) Object.assign(body, input.extra);
  return body;
}
