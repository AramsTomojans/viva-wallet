import { InputError } from './errors.ts';

/**
 * Euros (or any 2-decimal currency) to cents: 12.5 → 1250. Rounds away float
 * noise (19.99 * 100 = 1998.9999…) and refuses more than 2 decimals of real value.
 */
export function toCents(amount: number): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new InputError('VIVA_BAD_AMOUNT', `Amount must be a number, got ${String(amount)}`);
  const cents = Math.round(amount * 100);
  if (Math.abs(cents - amount * 100) > 1e-6 * Math.max(1, Math.abs(amount))) {
    throw new InputError('VIVA_BAD_AMOUNT', `Amount ${amount} has more than 2 decimals`);
  }
  return cents;
}

/** Cents to euros: 1250 → 12.5. */
export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

/** A positive whole number of cents, or InputError. */
export function assertCents(value: unknown, field: string, { allowZero = false } = {}): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new InputError('VIVA_BAD_AMOUNT', `${field} must be a whole number of cents${allowZero ? '' : ' above 0'} (12.50 € = 1250), got ${String(value)}`);
  }
  return value;
}
