// Read-only tour of the demo environment: token, a new order, the webhook key,
// and a transaction if you give one. Moves no money.
//   node --env-file=.env examples/demo.ts
import { VivaClient } from '../src/index.ts';

const env = process.env;
const viva = new VivaClient({
  environment: 'demo',
  clientId: env.VIVA_CLIENT_ID ?? '',
  clientSecret: env.VIVA_CLIENT_SECRET ?? '',
  merchantId: env.VIVA_MERCHANT_ID ?? '',
  apiKey: env.VIVA_API_KEY ?? '',
  ...(env.VIVA_SOURCE_CODE ? { sourceCode: env.VIVA_SOURCE_CODE } : {}),
});

const order = await viva.createOrder({ amount: 150, customerTrns: 'viva-wallet demo', merchantTrns: 'demo-1' });
console.log('Order', order.orderCode, '- pay it with a Viva test card at', order.checkoutUrl);

if (env.VIVA_MERCHANT_ID && env.VIVA_API_KEY) {
  console.log('Webhook key received:', (await viva.getWebhookKey()).length, 'characters');
}

if (env.VIVA_TRANSACTION_ID) {
  const t = await viva.getTransaction(env.VIVA_TRANSACTION_ID);
  console.log('Transaction', t ? { orderCode: t.orderCode, statusId: t.statusId, amount: t.amount } : 'not found');
}
