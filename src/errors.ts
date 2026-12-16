/**
 * Every error the library throws extends VivaError and carries a stable `code`,
 * so callers can branch on it without parsing messages.
 */
export class VivaError extends Error {
  readonly code: string;
  /**
   * True when a call that moves money (refund, capture, recurring charge, create
   * order) was cut off by a timeout or a broken connection. Viva may have done it
   * anyway: check the transaction before you repeat it, or you may refund twice.
   */
  readonly outcomeUnknown: boolean;
  constructor(code: string, message: string, options?: ErrorOptions & { outcomeUnknown?: boolean }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.outcomeUnknown = options?.outcomeUnknown ?? false;
  }
}

/** The library is used wrongly: missing credentials, unknown environment. A bug in the caller. */
export class ConfigError extends VivaError {}

/** The input cannot become a valid Viva request. Raised before anything is sent. */
export class InputError extends VivaError {}

/**
 * Viva refused the credentials: HTTP 401 or 403, or the token endpoint said no.
 * Smart Checkout calls use Client ID / Client Secret; refunds, captures, recurring
 * charges and the webhook key use Merchant ID / API key.
 */
export class AuthError extends VivaError {}

/** Viva did not answer within the timeout. Check `outcomeUnknown`. */
export class TimeoutError extends VivaError {}

/** Viva answered with an HTTP error status. */
export class HttpError extends VivaError {
  readonly status: number;
  /** First 500 characters of the body, for logs. */
  readonly body: string;
  /** X-Viva-CorrelationId header, if Viva sent one. Give it to Viva support. */
  readonly correlationId: string | null;
  constructor(status: number, body: string, correlationId: string | null, options?: { outcomeUnknown?: boolean }) {
    super(`VIVA_HTTP_${status}`, `Viva answered HTTP ${status}${summary(body)}`, options);
    this.status = status;
    this.body = body.slice(0, 500);
    this.correlationId = correlationId;
  }
}

/** Viva answered with something that is not the expected JSON. */
export class BadResponseError extends VivaError {}

/**
 * Viva processed the call and refused it: a refund, capture or recurring charge
 * came back with StatusId "E" or Success false. `eventId` and `errorText` are
 * Viva's own (for example 2056 "PaymentsInvalidAmountForVoid": refund larger
 * than the payment; 2055: already refunded).
 */
export class VivaApiError extends VivaError {
  readonly errorCode: number | null;
  readonly errorText: string;
  readonly eventId: number | null;
  constructor(errorCode: number | null, errorText: string, eventId: number | null) {
    super('VIVA_REJECTED', `Viva refused the request: ${errorText || 'no reason given'}${eventId ? ` (EventId ${eventId})` : ''}`);
    this.errorCode = errorCode;
    this.errorText = errorText;
    this.eventId = eventId;
  }
}

function summary(body: string): string {
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    const msg = j.message ?? j.Message ?? j.ErrorText ?? j.error_description ?? j.error;
    return typeof msg === 'string' && msg ? `: ${msg}` : '';
  } catch {
    return '';
  }
}
