# viva-wallet

[![npm](https://img.shields.io/npm/v/viva-wallet)](https://www.npmjs.com/package/viva-wallet)
[![CI](https://github.com/AramsTomojans/viva-wallet/actions/workflows/ci.yml/badge.svg)](https://github.com/AramsTomojans/viva-wallet/actions/workflows/ci.yml)

A Node.js client for [Viva Wallet](https://www.viva.com) (Viva.com) online payments: Smart Checkout orders, payment verification, webhooks, refunds, pre-auth capture and recurring charges.

It comes from the payment code of my own projects. It guards against the two most common mistakes in Viva integrations:

- **Trusting the webhook.** Anyone can POST a "payment created" JSON to your endpoint. Here a webhook is only read; the payment is confirmed by asking Viva.
- **Checking only the status.** A finished transaction is not proof that *this* order was paid. `verifyPayment()` also checks that the transaction belongs to the order and is for the right amount.

TypeScript, no dependencies, Node.js 22+.

## Install

```sh
npm install viva-wallet
```

## Credentials

In the Viva banking app, demo or live, under **Settings > API Access**:

| Option | Where | Needed for |
|---|---|---|
| `clientId`, `clientSecret` | Smart Checkout Credentials | orders, transactions, verification |
| `merchantId`, `apiKey` | Merchant ID and API Key | webhook key, refunds, capture, recurring charges |
| `sourceCode` | the 4-digit code of your payment source (website / app) | default payment source for orders |

Demo and live accounts are separate and so are their credentials. `environment` has no default on purpose: you always say which one you mean.

```ts
import { VivaClient } from 'viva-wallet';

const viva = new VivaClient({
  environment: 'demo', // or 'live'
  clientId: process.env.VIVA_CLIENT_ID,
  clientSecret: process.env.VIVA_CLIENT_SECRET,
  merchantId: process.env.VIVA_MERCHANT_ID,
  apiKey: process.env.VIVA_API_KEY,
  sourceCode: process.env.VIVA_SOURCE_CODE,
});
```

The OAuth token is fetched when needed, cached until a minute before it expires, and renewed once if Viva answers 401.

## Taking a payment

### 1. Create the order

Amounts are **whole cents**: 12.50 € is `1250`. A decimal amount is refused, so euros passed by mistake never turn into a charge 100 times smaller. `toCents(12.5)` converts.

```ts
const order = await viva.createOrder({
  amount: 1250,
  customerTrns: 'Order 42, 2 items',  // shown to the customer
  merchantTrns: '42',                 // your reference, comes back later
  customer: { email: 'maria@example.com', fullName: 'Maria P.', countryCode: 'GR', requestLang: 'el-GR' },
});

await db.orders.updateOne({ _id: 42 }, { $set: { vivaOrderCode: order.orderCode, amountCents: 1250 } });
res.redirect(order.checkoutUrl);
```

`orderCode` is a **string**. Viva order codes are 16 digits and can pass `Number.MAX_SAFE_INTEGER`; as a number they get rounded and Viva answers "OrderCode not found". The library keeps every digit, also in webhooks. Store it as a string too.

Redirect, do not use an iframe: Viva turns off Apple Pay, saved cards and several payment methods inside iframes.

Other order options: `paymentTimeout` (seconds, default 1800), `preauth`, `allowRecurring`, `maxInstallments`, `forceMaxInstallments`, `paymentNotification`, `tipAmount`, `disableExactAmount`, `disableCash`, `disableWallet`, `currencyCode`, `tags`, `cardTokens`, `sourceCode`, and `extra` for any other Create Payment Order field. Combinations Viva refuses (pre-auth with recurring or installments, more than 10 card tokens, and so on) throw `InputError` before anything is sent.

### 2. Confirm the payment

Viva sends the customer back to your Success URL with `t` (transaction ID) and `s` (order code). Do not trust these on their own: verify.

```ts
app.get('/payment/success', async (req, res) => {
  const order = await db.orders.findOne({ vivaOrderCode: String(req.query.s) });
  if (!order) return res.redirect('/payment/failed');

  const result = await viva.verifyPayment({
    transactionId: String(req.query.t),
    orderCode: order.vivaOrderCode,
    amount: order.amountCents,
  });

  if (result.paid) await markPaid(order, result.transaction.transactionId);
  res.redirect(result.paid ? '/thank-you' : '/payment/failed');
});
```

`verifyPayment()` asks Viva for the transaction and says `paid: true` only when all of these hold:

| Check | `reason` when it fails |
|---|---|
| Viva knows the transaction | `not_found` |
| it belongs to this order | `order_mismatch` |
| StatusId is `F` (finished) | `pending` (asynchronous method, ask again later) or `not_paid` |
| the amount is the one you asked for | `amount_mismatch` |
| the currency, if you pass `currencyCode` | `currency_mismatch` |

Make `markPaid` idempotent (do nothing if the order is already paid): the success page and the webhook will both arrive.

### 3. Webhooks

Viva recommends the webhook as the main confirmation, because asynchronous payment methods can finish hours later.

**Verification.** When you add a webhook URL in the banking app and press *Verify*, Viva sends a GET and expects your key back:

```ts
app.get('/viva/webhook', async (_req, res) => {
  res.json({ Key: await viva.getWebhookKey() });
});
```

**Notifications.** Answer 2xx quickly; Viva retries any other answer once an hour, 24 times.

```ts
import { parseWebhook, isVivaWebhookIp, WebhookEvent } from 'viva-wallet';

app.post('/viva/webhook', express.text({ type: '*/*' }), async (req, res) => {
  if (!isVivaWebhookIp(req.ip ?? '', 'live')) return res.sendStatus(403);

  const event = parseWebhook(req.body); // raw text keeps the order code exact
  if (event.eventTypeId === WebhookEvent.TransactionPaymentCreated) {
    const order = await db.orders.findOne({ vivaOrderCode: event.transaction.orderCode });
    if (order) {
      const result = await viva.verifyPayment({
        transactionId: event.transaction.transactionId!,
        orderCode: order.vivaOrderCode,
        amount: order.amountCents,
      });
      if (result.paid) await markPaid(order, event.transaction.transactionId);
    }
  }
  res.sendStatus(200);
});
```

`parseWebhook()` only reads the body; it proves nothing about who sent it. The proof is `verifyPayment()`, which asks Viva. `isVivaWebhookIp()` checks the source address against the IPs Viva publishes for live and demo (behind a proxy, set Express `trust proxy` so `req.ip` is the real client).

Events: `TransactionPaymentCreated` (1796), `TransactionReversalCreated` (1797, refund done), `TransactionFailed` (1798), `TransactionPriceCalculated` (1799), `AccountTransactionCreated` (2054), `OrderUpdated` (4865, order cancelled). Viva sends nothing when an order simply expires.

## Refunds, pre-auth capture, recurring charges

These use the Merchant ID and API key, and each needs a permission ticked in Settings > API Access ("Allow refunds"; "Allow recurring payments and pre-auth captures via API").

```ts
// Full or partial refund. Same-day payments are cancelled, older ones refunded.
// Also releases a pre-auth you will not capture.
const refund = await viva.refund(transactionId, { amount: 500 });

// Capture a pre-auth (order created with preauth: true). One capture releases the rest of the hold.
const captured = await viva.capture(preauthTransactionId, { amount: 10000, customerTrns: 'Room 12, 2 nights' });

// Charge again from a payment made with allowRecurring: true.
const charge = await viva.chargeRecurring(firstTransactionId, { amount: 990, merchantTrns: 'Subscription, March' });
```

The amount is always required: there is no "refund everything" default. Each returns the new transaction (`statusId: 'F'`). When Viva refuses, you get a `VivaApiError` with Viva's `eventId` and `errorText`, for example 2056 `PaymentsInvalidAmountForVoid` (refund larger than the payment) or 2055 (already refunded).

## Transactions

```ts
const t = await viva.getTransaction(transactionId); // null if Viva does not know it
t.statusId;     // 'F' finished, 'A' pending, 'E' failed, 'R' refunded, 'X' cancelled, 'C' captured pre-auth, 'M…' disputes
t.amount;       // 12.5 (euros, as Viva reports it)
t.amountCents;  // 1250
t.orderCode;    // string
t.raw;          // Viva's answer untouched
```

`TransactionStatus` and `TransactionType` name the codes.

## Errors

Every error extends `VivaError` and has a stable `code`.

| Error | When |
|---|---|
| `ConfigError` | missing credentials for the call, wrong `environment` |
| `InputError` | the request cannot be valid (amount not in cents, bad transaction ID, refused combination); nothing was sent |
| `AuthError` | Viva refused the credentials (401/403, or `invalid_client` on the token). Often demo credentials used on live or the reverse |
| `VivaApiError` | Viva processed the call and said no; see `eventId`, `errorText` |
| `HttpError` | any other HTTP error; `status`, `body`, `correlationId` (give it to Viva support) |
| `TimeoutError` | no answer within `timeoutMs` (default 30 s) |
| `BadResponseError` | the answer was not the expected JSON |

**`outcomeUnknown`.** When a call that moves money or creates an order is cut off (timeout, broken connection, 5xx), the error has `outcomeUnknown: true`: Viva may have done it. Check with `getTransaction()` before repeating a refund or a charge.

## What has been tested against Viva

Against the Viva **demo** environment, with the credentials of one of my projects:

- OAuth token, `createOrder()` (order created, checkout URL opened), `getWebhookKey()`
- `getTransaction()` on real demo payments, and on an unknown ID (null)
- `verifyPayment()`: paid for the right order and amount; `order_mismatch` for another order's transaction

Not yet run against Viva: `refund()`, `capture()`, `chargeRecurring()`. They follow Viva's documentation (amount in cents, Merchant ID + API key, `/api/transactions/{id}`) and are covered by unit tests, but have not moved money in a real account. Try them in demo first.

## Development

```sh
npm install
npm test        # unit tests, no network
npm run lint
npm run typecheck
npm run build
```

`examples/demo.ts` runs the read-only part against the demo environment with your credentials from `.env`.

## License

MIT
