import { AuthError, BadResponseError, HttpError, TimeoutError, VivaError } from './errors.ts';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface RequestOptions {
  method: 'GET' | 'POST' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  fetch: FetchLike;
  /** The call moves money or creates something at Viva, so a cut-off call has an unknown outcome. */
  changesData: boolean;
}

export interface RawResponse {
  status: number;
  body: string;
  correlationId: string | null;
}

/** One request with a timeout and typed errors. Returns the body as text; HTTP errors throw. */
export async function request(opts: RequestOptions): Promise<RawResponse> {
  let res: Response;
  let body: string;
  try {
    const init: RequestInit = { method: opts.method, headers: opts.headers, signal: AbortSignal.timeout(opts.timeoutMs) };
    if (opts.body !== undefined) init.body = opts.body;
    res = await opts.fetch(opts.url, init);
    // Inside the try: the timeout and connection errors can also hit while the body streams in.
    body = await res.text();
  } catch (err) {
    const outcomeUnknown = opts.changesData;
    const note = outcomeUnknown ? ' Viva may have done it anyway: check the transaction before repeating.' : '';
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new TimeoutError('VIVA_TIMEOUT', `Viva did not answer within ${opts.timeoutMs} ms.${note}`, { cause: err, outcomeUnknown });
    }
    throw new VivaError('VIVA_UNREACHABLE', `Connection to Viva failed.${note}`, { cause: err, outcomeUnknown });
  }
  const correlationId = res.headers.get('x-viva-correlationid');
  if (res.status === 401 || res.status === 403) {
    throw new AuthError('VIVA_UNAUTHORIZED', `Viva rejected the credentials (HTTP ${res.status}). Check the credentials and that demo/live matches the account.`);
  }
  if (res.status < 200 || res.status >= 300) {
    // A 5xx on a money call may still have gone through.
    throw new HttpError(res.status, body, correlationId, { outcomeUnknown: opts.changesData && res.status >= 500 });
  }
  return { status: res.status, body, correlationId };
}

/**
 * JSON.parse that keeps order codes as strings. Viva order codes are 16-digit
 * numbers and can pass Number.MAX_SAFE_INTEGER; Viva itself says to keep them as
 * strings, or the next call fails with "OrderCode not found".
 */
export function parseJson(text: string, what: string): unknown {
  const safe = text.replace(/("orderCode"\s*:\s*)(-?\d+)/gi, '$1"$2"');
  try {
    return JSON.parse(safe);
  } catch (err) {
    throw new BadResponseError('VIVA_BAD_JSON', `${what}: Viva did not answer with JSON`, { cause: err });
  }
}

export function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadResponseError('VIVA_BAD_RESPONSE', `${what}: unexpected answer from Viva`);
  }
  return value as Record<string, unknown>;
}

export function basic(user: string, password: string): string {
  return 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
}
