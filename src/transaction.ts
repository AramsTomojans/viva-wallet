import { asRecord } from './http.ts';

/** StatusId values from Viva's response codes page. */
export const TransactionStatus = {
  /** Completed successfully: the money is yours. */
  Finished: 'F',
  /** In progress, for example an asynchronous payment method that confirms later. */
  Pending: 'A',
  /** A pre-auth that has been captured. The capture itself is a separate transaction with F. */
  Captured: 'C',
  /** Not completed successfully. */
  Error: 'E',
  /** Fully or partially refunded. */
  Refunded: 'R',
  /** Cancelled by the merchant. */
  Cancelled: 'X',
  /** The cardholder disputed it with their bank. */
  Disputed: 'M',
  DisputeAwaitingResponse: 'MA',
  DisputeInProgress: 'MI',
  /** Dispute lost: the money went back to the cardholder. */
  DisputeLost: 'ML',
  DisputeWon: 'MW',
  SuspectedDispute: 'MS',
} as const;
export type TransactionStatusId = (typeof TransactionStatus)[keyof typeof TransactionStatus] | (string & {});

/** The common TransactionTypeId values. Full list: Viva's response codes page. */
export const TransactionType = {
  CardCapture: 0,
  CardPreauth: 1,
  CardRefund: 4,
  CardCharge: 5,
  CardChargeInstallments: 6,
  CardVoid: 7,
  WalletCharge: 9,
  WalletRefund: 11,
} as const;

export interface Transaction {
  transactionId: string | null;
  /** Kept as a string: order codes can exceed Number.MAX_SAFE_INTEGER. */
  orderCode: string | null;
  statusId: TransactionStatusId;
  /** Amount in euros, as Viva reports it (30.00). */
  amount: number | null;
  /** The same amount in cents (3000), to compare with what you asked for. */
  amountCents: number | null;
  /** ISO 4217 numeric, as a string: "978" is EUR. */
  currencyCode: string | null;
  email: string | null;
  fullName: string | null;
  merchantTrns: string | null;
  customerTrns: string | null;
  transactionTypeId: number | null;
  cardNumber: string | null;
  totalInstallments: number | null;
  /** When the transaction was made, as Viva wrote it. */
  insDate: string | null;
  /** Viva's answer untouched. */
  raw: Record<string, unknown>;
}

/** Reads a field in camelCase (checkout API) or PascalCase (webhooks, legacy API). */
function pick(o: Record<string, unknown>, name: string): unknown {
  if (o[name] !== undefined) return o[name];
  return o[name.charAt(0).toUpperCase() + name.slice(1)];
}

function str(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'bigint' ? String(v) : null;
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function parseTransaction(value: unknown, what = 'transaction'): Transaction {
  const o = asRecord(value, what);
  const amount = num(pick(o, 'amount'));
  return {
    transactionId: str(pick(o, 'transactionId')),
    orderCode: str(pick(o, 'orderCode')),
    statusId: str(pick(o, 'statusId')) ?? '',
    amount,
    amountCents: amount === null ? null : Math.round(amount * 100),
    currencyCode: str(pick(o, 'currencyCode')),
    email: str(pick(o, 'email')),
    fullName: str(pick(o, 'fullName')),
    merchantTrns: str(pick(o, 'merchantTrns')),
    customerTrns: str(pick(o, 'customerTrns')),
    transactionTypeId: num(pick(o, 'transactionTypeId')),
    cardNumber: str(pick(o, 'cardNumber')),
    totalInstallments: num(pick(o, 'totalInstallments')),
    insDate: str(pick(o, 'insDate')),
    raw: o,
  };
}
